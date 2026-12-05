import uuid


NM = "org.freedesktop.NetworkManager"
BASE = "/org/freedesktop/NetworkManager"
PROPERTIES = "org.freedesktop.DBus.Properties"
SETTINGS = NM + ".Settings"
DEVICE = NM + ".Device"
WIRELESS = DEVICE + ".Wireless"
CONNECTION = SETTINGS + ".Connection"
HOTSPOT_UUID = "7e8692bd-bc7f-4b79-9f35-5de99d436073"
HOTSPOT_NAME = "fdbck-well-setup"
HOTSPOT_IP = "192.168.4.1"
CLIENT_PREFIX = "fdbck-well: "


class NetworkError(Exception):
    pass


class NetworkManager:
    def __init__(self):
        import dbus

        self.dbus = dbus
        self.bus = dbus.SystemBus()

    @property
    def manager(self):
        return self.interface(BASE, NM)

    @property
    def settings(self):
        return self.interface(BASE + "/Settings", SETTINGS)

    def interface(self, path, interface):
        # Resolve the current owner on each lookup without subscribing to D-Bus signals.
        proxy = self.bus.get_object(NM, path)
        return self.dbus.Interface(proxy, interface)

    def properties(self, path, interface):
        return self.interface(path, PROPERTIES).GetAll(interface, timeout=3)

    def device(self):
        candidates = []
        for path in self.manager.GetDevices(timeout=3):
            props = self.properties(path, DEVICE)
            if props["DeviceType"] == 2:
                if props["Interface"] == "wlan0":
                    return path, props
                candidates.append((path, props))
        if len(candidates) != 1:
            raise NetworkError("NetworkManager не нашёл однозначный интерфейс Wi-Fi.")
        return candidates[0]

    def profiles(self):
        for path in self.settings.ListConnections(timeout=3):
            try:
                yield path, self.interface(path, CONNECTION).GetSettings(timeout=3)
            except self.dbus.DBusException as error:
                if error.get_dbus_name() != SETTINGS + ".InvalidConnection":
                    raise

    def hotspot_profile(self):
        for path, profile in self.profiles():
            if profile.get("connection", {}).get("uuid") == HOTSPOT_UUID:
                return path
        return None

    def configure_hotspot(self, password):
        d = self.dbus
        profile = self.profile(HOTSPOT_NAME, "wpa2", password, HOTSPOT_UUID)
        profile["802-11-wireless"].update({"mode": "ap", "band": "bg"})
        profile["ipv4"] = {
            "method": "shared",
            "address-data": d.Array([{
                "address": HOTSPOT_IP, "prefix": d.UInt32(24)
            }], signature="a{sv}")
        }
        path = self.hotspot_profile()
        if path:
            self.interface(path, CONNECTION).Update(profile, timeout=5)
        else:
            self.settings.AddConnection(profile, timeout=5)

    def hotspot_password(self):
        path = self.hotspot_profile()
        if not path:
            return ""
        key = "802-11-wireless-security"
        return str(self.interface(path, CONNECTION).GetSecrets(key, timeout=3)
                   .get(key, {}).get("psk", ""))

    def current(self):
        path, props = self.device()
        active_path = props["ActiveConnection"]
        if active_path == "/":
            return {}
        active = self.properties(active_path, NM + ".Connection.Active")
        wireless = self.properties(path, WIRELESS)
        address = None
        if props["State"] == 100 and active["Ip4Config"] != "/":
            addresses = self.properties(active["Ip4Config"], NM + ".IP4Config").get("AddressData", [])
            if addresses:
                address = str(addresses[0]["address"])
        ssid = None
        access_point = wireless["ActiveAccessPoint"]
        if access_point != "/":
            try:
                ssid = self.read_ssid(self.properties(access_point, NM + ".AccessPoint"))
            except self.dbus.DBusException:
                pass
        return {
            "uuid": str(active["Uuid"]),
            "ap": wireless["Mode"] == 3,
            "ssid": ssid,
            "address": address
        }

    @staticmethod
    def read_ssid(props):
        return bytes(props["Ssid"]).decode("utf-8", errors="replace")

    def request_scan(self):
        path, _ = self.device()
        self.interface(path, WIRELESS).RequestScan({}, timeout=3)

    def networks(self):
        path, _ = self.device()
        result = {}
        for ap in self.interface(path, WIRELESS).GetAccessPoints(timeout=3):
            try:
                props = self.properties(ap, NM + ".AccessPoint")
            except self.dbus.DBusException:
                continue
            ssid = self.read_ssid(props)
            if not ssid:
                continue
            if props["RsnFlags"] & 0x100:
                security = "wpa2"
            elif (props["Flags"] & 1) or props["RsnFlags"] or props["WpaFlags"]:
                security = "unsupported"
            else:
                security = "open"
            key = ssid, security
            strength = int(props["Strength"])
            if key not in result or strength > result[key]["strength"]:
                result[key] = {"ssid": ssid, "security": security, "strength": strength}
        return sorted(result.values(), key=lambda item: (-item["strength"], item["ssid"]))[:80]

    def activate_hotspot(self):
        path = self.hotspot_profile()
        if path is None:
            raise NetworkError("Профиль точки доступа не настроен.")
        device, _ = self.device()
        self.manager.ActivateConnection(path, device, "/", timeout=5)

    def profile(self, ssid, security, password, identity, hidden=False):
        d = self.dbus
        name = HOTSPOT_NAME if identity == HOTSPOT_UUID else CLIENT_PREFIX + ssid
        profile = {
            "connection": {
                "id": name, "uuid": identity, "type": "802-11-wireless", "autoconnect": False
            },
            "802-11-wireless": {"ssid": d.ByteArray(ssid.encode()), "mode": "infrastructure",
                                "hidden": hidden},
            "ipv4": {"method": "auto", "may-fail": False},
            "ipv6": {"method": "disabled"}
        }
        if security == "wpa2":
            profile["802-11-wireless-security"] = {"key-mgmt": "wpa-psk", "psk": password}
        return profile

    def try_network(self, ssid, security, password, hidden):
        identity = str(uuid.uuid4())
        profile = self.profile(ssid, security, password, identity, hidden)
        device, _ = self.device()
        path, _, _ = self.manager.AddAndActivateConnection2(
            profile, device, "/", {"persist": "volatile"}, timeout=5)
        return {"uuid": identity, "path": path, "profile": profile}

    def save_network(self, candidate):
        profile = candidate["profile"]
        profile["connection"]["autoconnect"] = True
        connection = self.interface(candidate["path"], CONNECTION)
        connection.Update2(profile, self.dbus.UInt32(0x1), {}, timeout=5)

        # Replace earlier profiles created by this application for the same SSID.
        name = profile["connection"]["id"]
        try:
            for path, previous in self.profiles():
                wifi = previous.get("802-11-wireless", {})
                if (path != candidate["path"] and previous.get("connection", {}).get("id") == name
                        and wifi.get("ssid") == profile["802-11-wireless"]["ssid"]):
                    self.interface(path, CONNECTION).Delete(timeout=3)
        except self.dbus.DBusException:
            # The new active profile is already saved.
            pass

    def discard_network(self, candidate):
        self.interface(candidate["path"], CONNECTION).Delete(timeout=3)
