"""Run the compensation integration fixture. Add --native-relay for the isolated HTTPS shop."""
import argparse
from contextlib import ExitStack
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

CLIENT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(CLIENT / "supabase/tests/rpc"))
sys.dont_write_bytecode = True
from shop_fixture_db import HERE, disposable_database

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--native-relay", action="store_true", help="Run the real relay and native PrestaShop cart")
parser.add_argument("--subnet", help="Unused private subnet for the internal test network")
options = parser.parse_args()
node = subprocess.check_output([shutil.which("node"), "-p", "process.execPath"], text=True).strip()
with ExitStack() as cleanup:
    directory = cleanup.enter_context(tempfile.TemporaryDirectory(prefix="sav-handlers-", dir="/tmp"))
    env, psql, run, sql = cleanup.enter_context(disposable_database(directory))
    # Supabase normally grants table access to its backend role on creation.
    sql("GRANT SELECT, INSERT, UPDATE ON public.rate_limit_buckets TO service_role")
    run(*psql, "-f", HERE / "issue_credit_number_emit.test.sql")
    fixture_env = {}
    if options.native_relay:
        sys.path.insert(0, str(CLIENT.parent / "integrations/prestashop/tests"))
        from native_relay import relay_fixture
        shop_dir = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix="sav-shop-")))
        fixture_env = cleanup.enter_context(relay_fixture(shop_dir, cleanup, options.subnet, node))
    subprocess.run([node, "node_modules/vitest/vitest.mjs", "run", "--config",
                    "tests/integration/shop-compensation/vitest.config.mts"],
                   cwd=CLIENT, env={**env, **fixture_env, "SAV_FIXTURE_SOCKET": directory}, check=True)
