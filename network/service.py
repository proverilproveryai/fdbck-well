import argparse
import getpass
import hmac
import json
import os
import re
import socketserver
import time

from manager import HOTSPOT_IP, HOTSPOT_NAME, HOTSPOT_UUID, NetworkError, NetworkManager


SOCKET_PATH = "/run/fdbck-network/control.sock"
CONNECT_TIMEOUT = 30
DEVICE_ERROR = "NetworkManager или интерфейс Wi-Fi недоступен."


def valid_psk(password):
    return isinstance(password, str) and (
        8 <= len(password) <= 63 and all(" " <= character <= "~" for character in password)
        or re.fullmatch(r"[a-fA-F0-9]{64}", password) is not None
    )


class Controller:
    def __init__(self, manager):
        self.manager = manager
        self.status = {"mode": "waiting", "ssid": None, "address": None, "error": None,
                       "hotspotName": HOTSPOT_NAME, "hotspotAddress": HOTSPOT_IP}
        self.no_address_since = time.monotonic()
        self.operation = None
        self.next_password_attempt = 0
        self.scan_due = None
        self.scan_requested = False
        self.scan_error = None
        self.networks = []
        self.next_check = 0

    def queue(self, action, delay=1, **fields):
        now = time.monotonic()
        self.operation = {"action": action, "start": now + delay, **fields}
        self.scan_due = None
        self.scan_requested = False
        self.status["mode"] = "switching"
        self.next_check = 0

    def request(self, request):
        action = request.get("action")
        if action == "status":
            return 200, {**self.status, "networks": self.networks, "scanError": self.scan_error,
                         "scanning": self.scan_due is not None}
        if self.operation:
            return 409, {"error": "Дождитесь окончания переключения Wi-Fi."}
        if action == "hotspot":
            if self.status["mode"] == "hotspot":
                return 200, {"mode": "hotspot"}
            password = request.get("password")
            if time.monotonic() < self.next_password_attempt:
                return 429, {"error": "Повторите попытку через секунду."}
            self.next_password_attempt = time.monotonic() + 1
            expected = self.manager.hotspot_password()
            if not isinstance(password, str) or not expected or not hmac.compare_digest(
                password.encode(), expected.encode()
            ):
                return 403, {"error": "Неверный пароль точки доступа."}
            self.status["error"] = None
            self.queue("hotspot")
            return 202, {"mode": "switching"}

        if action not in ("scan", "connect"):
            return 400, {"error": "Неизвестная команда Wi-Fi."}
        if self.status["mode"] != "hotspot":
            return 409, {"error": "Сначала подключитесь к точке fdbck-well-setup."}
        if action == "scan":
            if self.scan_due is None:
                self.scan_error = None
                self.scan_due = time.monotonic()
            return 202, {"scanning": True}

        ssid = request.get("ssid")
        security = request.get("security")
        password = request.get("password", "")
        hidden = request.get("hidden", False)
        if (not isinstance(ssid, str) or not 1 <= len(ssid.encode()) <= 32 or "\0" in ssid
                or security not in ("open", "wpa2") or not isinstance(hidden, bool)):
            return 400, {"error": "Проверьте имя и тип защиты сети."}
        if (security == "wpa2" and not valid_psk(password)) or (security == "open" and password != ""):
            return 400, {"error": "Для WPA2 нужен пароль из 8–63 печатных ASCII-символов или 64 цифр HEX."}
        self.status["error"] = None
        self.queue("connect", ssid=ssid, security=security, password=password, hidden=hidden)
        return 202, {"mode": "switching"}

    def scan(self, now):
        if self.scan_due is None or now < self.scan_due:
            return
        try:
            if not self.scan_requested:
                self.manager.request_scan()
                self.scan_requested = True
                self.scan_due = now + 3
                return
            self.networks = self.manager.networks()
        except Exception:
            self.scan_error = "Сканирование недоступно. Введите имя сети вручную."
        self.scan_due = None
        self.scan_requested = False

    def connect_failed(self, operation):
        candidate = operation.get("candidate")
        if candidate:
            try:
                self.manager.discard_network(candidate)
            except Exception:
                pass
        self.status["error"] = (
            "Не удалось подключиться к сети и сохранить её. Проверьте пароль и выдачу IP роутером."
        )
        self.queue("hotspot", delay=0)

    def advance(self, now, current):
        operation = self.operation
        if now < operation["start"]:
            return
        action = operation["action"]
        if "deadline" not in operation:
            operation["deadline"] = now + CONNECT_TIMEOUT
            try:
                if action == "hotspot":
                    if not self.hotspot_ready(current):
                        self.manager.activate_hotspot()
                else:
                    operation["candidate"] = self.manager.try_network(
                        operation["ssid"], operation["security"], operation.pop("password"),
                        operation["hidden"]
                    )
            except Exception:
                if action == "connect":
                    self.connect_failed(operation)
                else:
                    self.hotspot_failed(now)
                return
        if action == "connect":
            candidate = operation["candidate"]
            if current.get("uuid") == candidate["uuid"] and current.get("address") and not current.get("ap"):
                try:
                    self.manager.save_network(candidate)
                except Exception:
                    self.connect_failed(operation)
                    return
                self.operation = None
            elif now >= operation["deadline"]:
                self.connect_failed(operation)
        elif self.hotspot_ready(current):
            self.operation = None
        elif now >= operation["deadline"]:
            self.hotspot_failed(now)

    @staticmethod
    def hotspot_ready(current):
        return current.get("uuid") == HOTSPOT_UUID and current.get("address") == HOTSPOT_IP

    def hotspot_failed(self, now):
        self.operation = None
        self.no_address_since = now
        self.status.update(mode="error", ssid=None, address=None,
                           error="Точка доступа не запустилась. Проверьте Wi-Fi на Pi.")

    def tick(self):
        now = time.monotonic()
        if now < self.next_check:
            return
        self.next_check = now + 1
        try:
            current = self.manager.current()
        except Exception:
            if self.operation and now >= self.operation.get("deadline", self.operation["start"] + CONNECT_TIMEOUT):
                if self.operation["action"] == "connect":
                    self.connect_failed(self.operation)
                else:
                    self.hotspot_failed(now)
            self.status.update(mode="error", address=None, ssid=None, error=DEVICE_ERROR)
            return
        if self.status["error"] == DEVICE_ERROR:
            self.status["error"] = None
        if self.operation:
            self.advance(now, current)
            if self.operation:
                self.status["mode"] = "switching"
                return
        if self.hotspot_ready(current):
            if self.status["mode"] != "hotspot" and self.scan_due is None:
                self.scan_due = now
            self.status.update(mode="hotspot", ssid=HOTSPOT_NAME, address=HOTSPOT_IP)
            self.no_address_since = now
            self.scan(now)
        elif current.get("address") and not current.get("ap"):
            self.status.update(mode="connected", ssid=current.get("ssid"), address=current["address"])
            self.no_address_since = now
            self.scan_due = None
            self.scan_requested = False
        else:
            if self.status["mode"] != "error":
                self.status.update(mode="waiting", address=None, ssid=None)
            if now - self.no_address_since >= CONNECT_TIMEOUT:
                self.queue("hotspot", delay=0)


class Handler(socketserver.StreamRequestHandler):
    timeout = 2

    def handle(self):
        try:
            line = self.rfile.readline(4097)
            request = json.loads(line) if len(line) <= 4096 else None
            if not isinstance(request, dict):
                raise ValueError
            status, body = self.server.controller.request(request)
        except (ValueError, UnicodeError):
            status, body = 400, {"error": "Некорректный запрос."}
        except Exception:
            status, body = 503, {"error": "Сетевой сервис недоступен."}
        try:
            self.wfile.write(json.dumps({"status": status, "body": body}, ensure_ascii=False).encode() + b"\n")
        except OSError:
            pass


def serve(manager):
    os.umask(0o117)  # root and the rpi-projects service group can open the socket
    if os.path.exists(SOCKET_PATH):
        os.unlink(SOCKET_PATH)
    with socketserver.UnixStreamServer(SOCKET_PATH, Handler) as server:
        server.timeout = 0.25
        server.controller = Controller(manager)
        while True:
            server.handle_request()
            server.controller.tick()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--setup-hotspot", action="store_true")
    parser.add_argument("--if-missing", action="store_true")
    args = parser.parse_args()
    manager = NetworkManager()
    if args.setup_hotspot:
        if args.if_missing and manager.hotspot_profile() is not None:
            return
        if not os.isatty(0):
            raise SystemExit("Задайте пароль точки fdbck-well-setup в интерактивном терминале.")
        password = getpass.getpass("Новый пароль для Wi-Fi fdbck-well-setup: ")
        if not valid_psk(password):
            raise SystemExit("Пароль должен содержать 8–63 печатных ASCII-символа или 64 цифры HEX.")
        if password != getpass.getpass("Повторите пароль: "):
            raise SystemExit("Пароли точки не совпали.")
        try:
            manager.configure_hotspot(password)
        except Exception:
            raise SystemExit("Не удалось сохранить профиль точки в NetworkManager.") from None
    else:
        serve(manager)


if __name__ == "__main__":
    main()
