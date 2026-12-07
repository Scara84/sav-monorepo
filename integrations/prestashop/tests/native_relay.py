"""Connect the host SAV tests to the HTTPS shop without publishing Docker ports."""
from contextlib import contextmanager
from pathlib import Path
import secrets
import select
import shutil
import socketserver
import subprocess
from threading import Thread

from native_cart import cart_step, install_shop

SHOP_TLS_VHOST = """<VirtualHost *:443>
    ServerName 127.0.0.1
    DocumentRoot /var/www/html
    SSLEngine on
    SSLCertificateFile /etc/apache2/sav-fixture.crt
    SSLCertificateKeyFile /etc/apache2/sav-fixture.key
</VirtualHost>
"""

TLS_TUNNEL = """exec 3<>/dev/tcp/127.0.0.1/443 || exit
cat <&3 &
reader=$!
trap 'kill "$reader" 2>/dev/null || true' EXIT
cat >&3
"""


@contextmanager
def relay_fixture(directory, node, api_url, api_key, docker_env, cert, key):
    token = secrets.token_urlsafe(32)
    relay_script = Path(__file__).with_name("native_relay.mjs")
    relay_env = {
        **docker_env, "NODE_EXTRA_CA_CERTS": str(cert), "SAV_FIXTURE_TLS_KEY": str(key),
        "SAV_FIXTURE_DIR": str(directory), "SHOP_CODE_RELAY_TOKEN": token,
        "SHOP_VOUCHER_PRESTASHOP_API_URL": api_url, "SHOP_VOUCHER_PRESTASHOP_KEY": api_key,
    }
    with subprocess.Popen([node, relay_script], env=relay_env, stdout=subprocess.PIPE, text=True) as relay:
        try:
            ready, _, _ = select.select([relay.stdout], [], [], 10)
            port = relay.stdout.readline().strip() if ready else ""
            if not port.isdecimal():
                raise RuntimeError("The isolated HTTPS relay did not start")
            yield {
                "SHOP_CODE_RELAY_TOKEN": token,
                "SHOP_CODE_CONNECTOR_URL": f"https://127.0.0.1:{port}/sav-vouchers",
            }
        finally:
            relay.terminate()


@contextmanager
def native_fixture(directory, cleanup, subnet, node, *, direct):
    shop, docker, docker_command, docker_env = install_shop(directory, cleanup, subnet)
    invoice = cart_step(docker, shop, "direct-prepare" if direct else "relay-prepare")
    cert, key = directory / "tls.crt", directory / "tls.key"
    subprocess.run([shutil.which("openssl"), "req", "-x509", "-nodes", "-newkey", "rsa:2048",
                    "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", key, "-out", cert], env=docker_env, capture_output=True, check=True)
    vhost = directory / "sav-fixture.conf"
    vhost.write_text(SHOP_TLS_VHOST)
    for file, target in [(cert, "sav-fixture.crt"), (key, "sav-fixture.key"), (vhost, "sites-available/sav-fixture.conf")]:
        docker("cp", str(file), f"{shop}:/etc/apache2/{target}")
    docker("exec", shop, "a2enmod", "ssl")
    docker("exec", shop, "a2ensite", "sav-fixture")
    docker("exec", shop, "apache2ctl", "-k", "graceful")

    class Tunnel(socketserver.BaseRequestHandler):
        def handle(self):
            with subprocess.Popen([*docker_command, "exec", "-i", shop, "bash", "-c", TLS_TUNNEL],
                                  env=docker_env, stdin=self.request, stdout=self.request,
                                  stderr=subprocess.DEVNULL) as bridge:
                try:
                    bridge.wait(timeout=60)
                except subprocess.TimeoutExpired:
                    bridge.kill()

    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Tunnel) as tunnel:
        tunnel.daemon_threads = True
        worker = Thread(target=tunnel.serve_forever)
        worker.start()
        try:
            api_url = f"https://127.0.0.1:{tunnel.server_address[1]}/api"
            api_key = docker("exec", "-u", "www-data", shop, "cat", "/tmp/native_cart_webservice_key").stdout
            fixture_env = {
                "NODE_EXTRA_CA_CERTS": str(cert), "SAV_FIXTURE_NATIVE_DIR": str(directory),
                "SAV_FIXTURE_INVOICE": invoice,
            }
            if direct:
                reader_key = docker("exec", "-u", "www-data", shop, "cat", "/tmp/native_cart_invoice_key").stdout
                yield {
                    **fixture_env, "SHOP_CODE_CONNECTOR_URL": "prestashop-direct",
                    "PRESTASHOP_API_URL": api_url, "SHOP_CODE_PRESTASHOP_API_KEY": api_key,
                    "PRESTASHOP_API_KEY": reader_key,
                }
            else:
                with relay_fixture(directory, node, api_url, api_key, docker_env, cert, key) as relay_env:
                    yield {**fixture_env, **relay_env}
            code, operation = (directory / "confirmed").read_text().split()
            cart_step(docker, shop, "https-verify", code, operation)
            for step in ["wrong", "consume", "wrong-residual", "residual", "spent"]:
                cart_step(docker, shop, step)
        finally:
            tunnel.shutdown()
            worker.join()
