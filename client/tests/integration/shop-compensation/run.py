"""From the repository root: python3 client/tests/integration/shop-compensation/run.py"""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

CLIENT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(CLIENT / "supabase/tests/rpc"))
sys.dont_write_bytecode = True
from shop_fixture_db import HERE, disposable_database

node = subprocess.check_output([shutil.which("node"), "-p", "process.execPath"], text=True).strip()
with tempfile.TemporaryDirectory(prefix="sav-handlers-", dir="/tmp") as directory:
    with disposable_database(directory) as (env, psql, run, sql):
        # Supabase normally grants table access to its backend role on creation.
        sql("GRANT SELECT, INSERT, UPDATE ON public.rate_limit_buckets TO service_role")
        run(*psql, "-f", HERE / "issue_credit_number_emit.test.sql")
        subprocess.run([node, "node_modules/vitest/vitest.mjs", "run", "--config",
                        "tests/integration/shop-compensation/vitest.config.mts"],
                       cwd=CLIENT, env={**env, "SAV_FIXTURE_SOCKET": directory}, check=True)
