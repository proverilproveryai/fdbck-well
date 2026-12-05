#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>

#include <drm.h>
#include <drm_fourcc.h>
#include <xf86drm.h>
#include <xf86drmMode.h>
#include <gst/app/gstappsink.h>
#include <gst/video/video.h>

enum { PANEL_WIDTH = 480, PANEL_HEIGHT = 320, SQUARE = 320, PIXEL_BYTES = 2 };

struct Display {
    int fd;
    uint32_t connector;
    uint32_t crtc;
    drmModeCrtcPtr previous;
    uint32_t framebuffer;
    struct drm_mode_create_dumb buffer;
    uint8_t *pixels;
    bool modeset;
};

static volatile sig_atomic_t stopping;

static void stop(int signal_number)
{
    (void)signal_number;
    stopping = 1;
}

static uint32_t choose_crtc(int fd, const drmModeRes *resources,
                            const drmModeConnector *connector)
{
    if (connector->encoder_id) {
        drmModeEncoderPtr encoder = drmModeGetEncoder(fd, connector->encoder_id);
        if (encoder) {
            uint32_t active_crtc = encoder->crtc_id;
            drmModeFreeEncoder(encoder);
            if (active_crtc)
                return active_crtc;
        }
    }

    for (int i = 0; i < connector->count_encoders; i++) {
        drmModeEncoderPtr encoder = drmModeGetEncoder(fd, connector->encoders[i]);
        if (!encoder)
            continue;
        uint32_t possible = encoder->possible_crtcs;
        drmModeFreeEncoder(encoder);
        for (int j = 0; j < resources->count_crtcs && j < 32; j++) {
            if (possible & (UINT32_C(1) << j))
                return resources->crtcs[j];
        }
    }
    return 0;
}

static bool find_mode(struct Display *display, drmModeModeInfo *mode)
{
    drmModeResPtr resources = drmModeGetResources(display->fd);
    if (!resources)
        return false;

    for (int i = 0; i < resources->count_connectors && !display->crtc; i++) {
        drmModeConnectorPtr connector = drmModeGetConnector(display->fd, resources->connectors[i]);
        if (!connector)
            continue;
        if (connector->connection == DRM_MODE_CONNECTED) {
            for (int j = 0; j < connector->count_modes; j++) {
                if (connector->modes[j].hdisplay == PANEL_WIDTH &&
                    connector->modes[j].vdisplay == PANEL_HEIGHT) {
                    display->crtc = choose_crtc(display->fd, resources, connector);
                    display->connector = connector->connector_id;
                    *mode = connector->modes[j];
                    break;
                }
            }
        }
        drmModeFreeConnector(connector);
    }
    drmModeFreeResources(resources);
    return display->crtc != 0;
}

static bool open_display(struct Display *display)
{
    display->fd = drmOpen("ili9486", NULL);
    if (display->fd < 0) {
        fprintf(stderr, "ERROR: could not open the ILI9486 DRM device\n");
        return false;
    }
    if (!drmIsMaster(display->fd) && drmSetMaster(display->fd) != 0) {
        perror("ERROR: could not acquire ILI9486 DRM master");
        return false;
    }
    drmModeModeInfo mode;
    if (!find_mode(display, &mode)) {
        fprintf(stderr, "ERROR: no connected 480x320 mode on ILI9486\n");
        return false;
    }
    display->previous = drmModeGetCrtc(display->fd, display->crtc);
    if (!display->previous) {
        perror("ERROR: could not save the ILI9486 display state");
        return false;
    }

    struct drm_mode_create_dumb *buffer = &display->buffer;
    *buffer = (struct drm_mode_create_dumb){
        .width = PANEL_WIDTH, .height = PANEL_HEIGHT, .bpp = 16
    };
    if (drmIoctl(display->fd, DRM_IOCTL_MODE_CREATE_DUMB, buffer) < 0) {
        perror("ERROR: could not allocate the TFT buffer");
        return false;
    }
    uint32_t handles[4] = {buffer->handle};
    uint32_t pitches[4] = {buffer->pitch};
    uint32_t offsets[4] = {0};
    if (drmModeAddFB2(display->fd, PANEL_WIDTH, PANEL_HEIGHT, DRM_FORMAT_RGB565,
                      handles, pitches, offsets, &display->framebuffer, 0) != 0) {
        perror("ERROR: could not create the RGB565 framebuffer");
        return false;
    }
    struct drm_mode_map_dumb mapping = {.handle = buffer->handle};
    if (drmIoctl(display->fd, DRM_IOCTL_MODE_MAP_DUMB, &mapping) < 0) {
        perror("ERROR: could not map the TFT buffer");
        return false;
    }
    void *pixels = mmap(NULL, buffer->size, PROT_READ | PROT_WRITE, MAP_SHARED,
                        display->fd, mapping.offset);
    if (pixels == MAP_FAILED) {
        perror("ERROR: could not map the TFT pixels");
        return false;
    }
    display->pixels = pixels;
    memset(display->pixels, 0, buffer->size);
    if (drmModeSetCrtc(display->fd, display->crtc, display->framebuffer, 0, 0,
                       &display->connector, 1, &mode) != 0) {
        perror("ERROR: could not set ILI9486 mode");
        return false;
    }
    display->modeset = true;
    return true;
}

static void close_display(struct Display *display)
{
    if (display->fd < 0)
        return;
    if (display->modeset) {
        drmModeCrtcPtr previous = display->previous;
        bool restored = previous->mode_valid && previous->buffer_id &&
            drmModeSetCrtc(display->fd, display->crtc, previous->buffer_id,
                           previous->x, previous->y, &display->connector, 1,
                           &previous->mode) == 0;
        if (!restored)
            drmModeSetCrtc(display->fd, display->crtc, 0, 0, 0, NULL, 0, NULL);
    }
    if (display->pixels)
        munmap(display->pixels, display->buffer.size);
    if (display->framebuffer)
        drmModeRmFB(display->fd, display->framebuffer);
    if (display->buffer.handle) {
        struct drm_mode_destroy_dumb destroy = {.handle = display->buffer.handle};
        drmIoctl(display->fd, DRM_IOCTL_MODE_DESTROY_DUMB, &destroy);
    }
    if (display->previous)
        drmModeFreeCrtc(display->previous);
    drmClose(display->fd);
}

static bool draw_square(const struct Display *display, GstSample *sample)
{
    GstVideoInfo info;
    GstVideoFrame frame;
    if (!gst_video_info_from_caps(&info, gst_sample_get_caps(sample)) ||
        GST_VIDEO_INFO_WIDTH(&info) != SQUARE || GST_VIDEO_INFO_HEIGHT(&info) != SQUARE ||
        GST_VIDEO_INFO_FORMAT(&info) != GST_VIDEO_FORMAT_RGB16 ||
        !gst_video_frame_map(&frame, &info, gst_sample_get_buffer(sample), GST_MAP_READ)) {
        fprintf(stderr, "ERROR: could not read the %dx%d RGB565 video frame\n", SQUARE, SQUARE);
        return false;
    }

    const uint8_t *source = GST_VIDEO_FRAME_PLANE_DATA(&frame, 0);
    int stride = GST_VIDEO_FRAME_PLANE_STRIDE(&frame, 0);
    drmModeClip area = {
        .x1 = (PANEL_WIDTH - SQUARE) / 2,
        .y1 = (PANEL_HEIGHT - SQUARE) / 2,
        .x2 = (PANEL_WIDTH + SQUARE) / 2,
        .y2 = (PANEL_HEIGHT + SQUARE) / 2
    };
    size_t pitch = display->buffer.pitch;
    uint8_t *target = display->pixels + area.y1 * pitch + area.x1 * PIXEL_BYTES;
    for (int row = 0; row < SQUARE; row++) {
        memcpy(target, source, SQUARE * PIXEL_BYTES);
        if (row + 1 < SQUARE) {
            source += stride;
            target += pitch;
        }
    }
    gst_video_frame_unmap(&frame);

    // Keep the same scanout buffer. The damage rectangle limits the SPI transfer.
    if (drmModeDirtyFB(display->fd, display->framebuffer, &area, 1) != 0) {
        perror("ERROR: ILI9486 rejected the partial update (DRM_MODE_DIRTYFB)");
        return false;
    }
    return true;
}

static void report_pipeline_error(GstMessage *message)
{
    GError *error = NULL;
    gchar *details = NULL;
    gst_message_parse_error(message, &error, &details);
    fprintf(stderr, "ERROR: %s\n", error->message);
    if (details)
        fprintf(stderr, "%s\n", details);
    g_error_free(error);
    g_free(details);
    gst_message_unref(message);
}

static int play(GstElement *pipeline, GstAppSink *sink, struct Display *display)
{
    GstBus *bus = gst_element_get_bus(pipeline);
    if (gst_element_set_state(pipeline, GST_STATE_PLAYING) == GST_STATE_CHANGE_FAILURE) {
        GstMessage *error = gst_bus_pop_filtered(bus, GST_MESSAGE_ERROR);
        if (error)
            report_pipeline_error(error);
        else
            fprintf(stderr, "ERROR: could not start the video pipeline\n");
        gst_object_unref(bus);
        return EXIT_FAILURE;
    }

    int result = EXIT_SUCCESS;
    bool ready = false;
    gint64 interval_start = g_get_monotonic_time();
    unsigned updates = 0;
    while (!stopping) {
        GstMessage *message = gst_bus_pop_filtered(bus, GST_MESSAGE_ERROR | GST_MESSAGE_EOS);
        if (message) {
            result = EXIT_FAILURE;
            if (GST_MESSAGE_TYPE(message) == GST_MESSAGE_ERROR)
                report_pipeline_error(message);
            else {
                fprintf(stderr, "ERROR: video stream ended\n");
                gst_message_unref(message);
            }
            break;
        }

        GstSample *sample = gst_app_sink_try_pull_sample(sink, 50 * GST_MSECOND);
        if (sample) {
            bool drawn = draw_square(display, sample);
            gst_sample_unref(sample);
            if (!drawn) {
                result = stopping ? EXIT_SUCCESS : EXIT_FAILURE;
                break;
            }
            updates++;
            GstState state;
            if (!ready && gst_element_get_state(pipeline, &state, NULL, 0) != GST_STATE_CHANGE_FAILURE &&
                state == GST_STATE_PLAYING) {
                puts("FDBCK_TFT_READY");
                fflush(stdout);
                ready = true;
            }
        }

        gint64 now = g_get_monotonic_time();
        gint64 elapsed = now - interval_start;
        if (elapsed >= 5 * G_USEC_PER_SEC) {
            printf("TFT DRM: %.1f updates/s (%u completed in %.2f s)\n",
                   updates * (double)G_USEC_PER_SEC / elapsed, updates,
                   (double)elapsed / G_USEC_PER_SEC);
            fflush(stdout);
            interval_start = now;
            updates = 0;
        }
    }
    gst_object_unref(bus);
    return result;
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        fprintf(stderr, "ERROR: expected video pipeline arguments\n");
        return EXIT_FAILURE;
    }
    struct sigaction action = {.sa_handler = stop};
    sigemptyset(&action.sa_mask);
    sigaction(SIGINT, &action, NULL);
    sigaction(SIGTERM, &action, NULL);

    gst_init(NULL, NULL);
    GError *error = NULL;
    GstElement *pipeline = gst_parse_launchv_full((const gchar **)(argv + 1), NULL,
                                                  GST_PARSE_FLAG_FATAL_ERRORS, &error);
    if (!pipeline) {
        fprintf(stderr, "ERROR: %s\n", error ? error->message : "invalid video pipeline");
        g_clear_error(&error);
        return EXIT_FAILURE;
    }
    GstElement *sink = GST_IS_PIPELINE(pipeline)
        ? gst_bin_get_by_name(GST_BIN(pipeline), "tft_square") : NULL;
    struct Display display = {.fd = -1};
    int result = EXIT_FAILURE;
    if (!GST_IS_APP_SINK(sink))
        fprintf(stderr, "ERROR: expected the tft_square appsink\n");
    else if (!stopping && open_display(&display))
        result = play(pipeline, GST_APP_SINK(sink), &display);

    gst_element_set_state(pipeline, GST_STATE_NULL);
    close_display(&display);
    if (sink)
        gst_object_unref(sink);
    gst_object_unref(pipeline);
    return result;
}
