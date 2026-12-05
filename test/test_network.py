import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "network"))

from manager import BASE, HOTSPOT_IP, HOTSPOT_UUID, NM, NetworkManager
from service import Controller


HOTSPOT = {"uuid": HOTSPOT_UUID, "ap": True, "address": HOTSPOT_IP}
CONNECTED = {"uuid": "network", "ap": False, "ssid": "Тест", "address": "10.0.0.5"}


class NetworkManagerBusTest(unittest.TestCase):
    def test_hotspot_profile_lookup_without_dbus_main_loop(self):
        lookups = []
        owner = ":1.10"

        def get_object(name, path, *, follow_name_owner_changes=False):
            if follow_name_owner_changes:
                raise RuntimeError("The synchronous client has no D-Bus main loop")
            lookups.append((name, path, owner))
            return {"owner": owner}

        def make_interface(proxy, interface):
            return SimpleNamespace(ListConnections=lambda **_: ["/connection"],
                                   GetSettings=lambda **_: {
                                       "connection": {"uuid": HOTSPOT_UUID},
                                       "owner": proxy["owner"]
                                   })

        dbus = SimpleNamespace(SystemBus=lambda: SimpleNamespace(get_object=get_object),
                               Interface=make_interface, DBusException=RuntimeError)
        with patch.dict(sys.modules, {"dbus": dbus}):
            manager = NetworkManager()
            self.assertEqual(manager.hotspot_profile(), "/connection")
            owner = ":1.11"
            self.assertEqual(list(manager.profiles())[0][1]["owner"], ":1.11")
        for service_owner in (":1.10", ":1.11"):
            self.assertIn((NM, BASE + "/Settings", service_owner), lookups)


class MockManager:
    def __init__(self):
        self.state = {}
        self.events = []

    def current(self):
        return self.state

    def hotspot_password(self):
        return "setup-password"

    def activate_hotspot(self):
        self.events.append("hotspot")
        self.state = HOTSPOT

    def try_network(self, ssid, security, password, hidden):
        self.events.append(("try", ssid, security, password, hidden))
        self.state = {"uuid": "network", "ap": False}
        return {"uuid": "network"}

    def save_network(self, candidate):
        self.events.append(("saved", candidate))

    def discard_network(self, candidate):
        self.events.append(("discarded", candidate))

    def request_scan(self):
        self.events.append("scan")

    def networks(self):
        return [{"ssid": "Тест", "security": "wpa2", "strength": 70}]


class NetworkTest(unittest.TestCase):
    def setUp(self):
        self.now = 10
        clock = patch("service.time.monotonic", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.manager = MockManager()
        self.controller = Controller(self.manager)

    def tick(self, elapsed=1):
        self.now += elapsed
        self.controller.tick()

    def status(self):
        return self.controller.request({"action": "status"})[1]

    def connect(self, **overrides):
        command = {"action": "connect", "ssid": "Тест", "security": "wpa2", "password": "network-password"}
        command.update(overrides)
        return self.controller.request(command)

    def test_boot_fallback_and_scan(self):
        self.tick(29)
        self.assertEqual(self.status()["mode"], "waiting")
        self.tick()
        self.tick()
        self.tick()
        self.assertEqual(self.status()["mode"], "hotspot")
        self.tick(3)
        self.assertEqual(self.status()["networks"][0]["ssid"], "Тест")
        self.assertEqual(self.manager.events, ["hotspot", "scan"])

    def test_saved_network_and_existing_hotspot_survive_service_start(self):
        for state, mode in ((CONNECTED, "connected"), (HOTSPOT, "hotspot")):
            with self.subTest(mode=mode):
                self.manager.state = state
                self.controller = Controller(self.manager)
                self.tick(40)
                self.assertEqual(self.status()["mode"], mode)
                self.assertNotIn("hotspot", self.manager.events)

    def test_join_saves_only_after_dhcp(self):
        self.manager.state = HOTSPOT
        self.tick()
        self.assertEqual(self.connect(password="short")[0], 400)
        self.assertEqual(self.connect()[0], 202)
        self.assertEqual(self.connect()[0], 409)
        self.tick()
        self.assertEqual(self.status()["mode"], "switching")
        self.assertNotIn(("saved", {"uuid": "network"}), self.manager.events)
        self.manager.state = CONNECTED
        self.tick()
        self.assertIn(("saved", {"uuid": "network"}), self.manager.events)
        self.assertEqual(self.status()["address"], "10.0.0.5")
        self.assertNotIn("password", self.status())

    def test_failed_connection_restores_hotspot_without_saving(self):
        self.manager.state = HOTSPOT
        self.tick()
        self.assertEqual(self.connect()[0], 202)
        self.tick()
        self.tick(30)
        self.tick()
        self.tick()
        self.assertEqual(self.status()["mode"], "hotspot")
        self.assertTrue(self.status()["error"])
        self.assertIn(("discarded", {"uuid": "network"}), self.manager.events)
        self.assertNotIn(("saved", {"uuid": "network"}), self.manager.events)

    def test_loss_of_ipv4_starts_fallback_and_manual_switch_requires_password(self):
        self.manager.state = CONNECTED
        self.tick()
        self.assertEqual(self.controller.request({"action": "hotspot", "password": "wrong"})[0], 403)
        self.tick()
        self.assertEqual(self.controller.request({"action": "hotspot", "password": "setup-password"})[0], 202)
        self.tick()
        self.tick()
        self.assertEqual(self.status()["mode"], "hotspot")

        self.manager.state = CONNECTED
        self.controller = Controller(self.manager)
        self.tick()
        self.manager.state = {}
        self.tick(30)
        self.tick()
        self.tick()
        self.assertEqual(self.status()["mode"], "hotspot")


if __name__ == "__main__":
    unittest.main()
