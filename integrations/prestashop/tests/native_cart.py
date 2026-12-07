"""From the repository root: python3 integrations/prestashop/tests/native_cart.py

Requires Python 3, curl, a local Docker Engine, and locally cached official images
prestashop/prestashop:8.2.8-8.1-apache and mariadb:10.11. The host downloads the
two public translation packs. Containers use a new internal network, no published
ports, disposable data, and no existing shop configuration.
"""
import argparse
from contextlib import ExitStack
from pathlib import Path
import os
import shutil
import secrets
import subprocess
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
SHOP_IMAGE = "prestashop/prestashop:8.2.8-8.1-apache"
DB_IMAGE = "mariadb:10.11"


def install_shop(directory, cleanup, subnet):
    sockets = [Path("/var/run/docker.sock"), Path.home() / ".docker/run/docker.sock",
               Path.home() / ".colima/default/docker.sock"]
    socket = next((path for path in sockets if path.is_socket()), None)
    if socket is None:
        raise RuntimeError("A local Docker Unix socket is required")
    docker_config = directory / "docker"
    docker_config.mkdir()
    client_env = {"PATH": os.defpath, "HOME": str(directory)}

    command = [shutil.which("docker"), "--config", str(docker_config), "-H", f"unix://{socket}"]

    def docker(*args, check=True):
        return subprocess.run([*command, *args], check=check, capture_output=True, text=True, env=client_env)

    docker("image", "inspect", "--format", "{{.Id}}", SHOP_IMAGE, DB_IMAGE)
    prefix = "sav-cart-" + uuid.uuid4().hex[:12]
    db, shop = prefix + "-db", prefix + "-shop"
    password = secrets.token_urlsafe(32)

    def env_file(name, settings):
        path = directory / name
        path.touch(mode=0o600)
        path.write_text("".join(f"{key}={value}\n" for key, value in settings.items()))
        return str(path)

    packs = []
    for iso, locale in [("en", "en-US"), ("fr", "fr-FR")]:
        pack = directory / (locale + ".zip")
        subprocess.run(["curl", "-qfsSL", "--max-time", "30",
                        f"https://i18n.prestashop-project.org/translations/8.2.8/{locale}/{locale}.zip",
                        "-o", str(pack)], check=True, env=client_env)
        marker = directory / f"{iso}.gzip"
        marker.touch()
        for source, target in [(pack, f"sf-{locale}.zip"), (marker, f"{iso}.gzip")]:
            packs.extend(["-v", f"{source}:/var/www/html/translations/{target}:ro"])

    subnet_options = ["--subnet", subnet] if subnet else []
    docker("network", "create", "--internal", *subnet_options, prefix)
    cleanup.callback(docker, "network", "rm", prefix, check=False)

    def container(name, image, settings, *mounts):
        docker("run", "-d", "--pull=never", "--network", prefix, "--name", name,
               "--env-file", env_file(name, settings), *mounts, image)
        cleanup.callback(docker, "rm", "-fv", name, check=False)

    container(db, DB_IMAGE, {"MARIADB_ROOT_PASSWORD": password, "MARIADB_DATABASE": "prestashop"})
    container(shop, SHOP_IMAGE, {
        "DB_SERVER": db, "DB_NAME": "prestashop", "DB_USER": "root", "DB_PASSWD": password,
        "PS_INSTALL_AUTO": "1", "PS_ALL_LANGUAGES": "0", "PS_LANGUAGE": "en", "PS_COUNTRY": "fr",
        "PS_DOMAIN": "127.0.0.1", "ADMIN_MAIL": "fixture@example.test",
        "ADMIN_PASSWD": secrets.token_urlsafe(32), "SAV_NATIVE_FIXTURE": "disposable",
    }, *packs)
    deadline = time.monotonic() + 180
    while docker("exec", shop, "test", "!", "-d", "/var/www/html/install", check=False).returncode:
        if time.monotonic() >= deadline or docker("inspect", "-f", "{{.State.Running}}", shop).stdout.strip() != "true":
            raise RuntimeError("The isolated shop installer did not finish")
        time.sleep(1)
    docker("cp", str(HERE.parent / "savvouchers"), f"{shop}:/var/www/html/modules/")
    docker("exec", shop, "chown", "-R", "www-data:www-data", "/var/www/html/modules/savvouchers")
    docker("exec", "-u", "www-data", shop, "php", "bin/console", "prestashop:module", "install", "savvouchers")
    docker("cp", str(HERE / "native_cart_fixture.php"), f"{shop}:/tmp/native_cart_fixture.php")
    docker("cp", str(HERE / "native_original_payment.php"), f"{shop}:/tmp/native_original_payment.php")
    return shop, docker, command, client_env


def cart_step(docker, shop, step, *args):
    result = docker("exec", "-u", "www-data", shop, "php", "-d", "zend.exception_ignore_args=1",
                    "/tmp/native_cart_fixture.php", step, *args, check=False)
    if result.returncode:
        raise RuntimeError(f"Native cart assertion failed at {step}: {result.stdout.strip()}")
    print(f"{step}: passed", flush=True)
    return result.stdout.strip()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--subnet", help="Unused private subnet for the internal test network")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="sav-cart-") as directory, ExitStack() as cleanup:
        shop, docker, _, _ = install_shop(Path(directory), cleanup, options.subnet)
        for step in ["issue", "wrong", "consume", "wrong-residual", "residual", "spent", "original-payment"]:
            cart_step(docker, shop, step)
