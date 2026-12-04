"""Migrate a fresh PostgreSQL cluster reachable only on a private Unix socket."""
from contextlib import ExitStack, contextmanager
from pathlib import Path
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
BIN = Path(shutil.which("initdb")).parent


@contextmanager
def disposable_database(directory, *, before_migration=None):
    # No inherited libpq settings, user startup files, credentials or TCP listeners.
    env = {"HOME": directory, "PATH": f"{BIN}:/usr/bin:/bin", "LC_ALL": "C",
           "PGOPTIONS": "-c statement_timeout=8000"}
    data = f"{directory}/db"

    def run(*args, **kwargs):
        return subprocess.run(args, env=env, text=True, check=True, **kwargs)

    run(BIN / "initdb", "-D", data, "-U", "fixture", "-A", "trust", stdout=subprocess.DEVNULL)
    run(BIN / "pg_ctl", "-D", data, "-l", f"{directory}/postgres.log",
        "-o", f"-k {directory} -c listen_addresses=''", "-w", "start")
    with ExitStack() as cleanup:
        cleanup.callback(run, BIN / "pg_ctl", "-D", data, "-m", "immediate", "-w", "stop")
        psql = [BIN / "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1",
                "-h", directory, "-d", "postgres", "-U", "fixture"]

        def sql(statement):
            return run(*psql, "-c", statement, capture_output=True).stdout.strip()

        sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS")
        for migration in sorted((HERE.parents[1] / "migrations").glob("*.sql")):
            if migration.name == before_migration:
                break
            result = subprocess.run([*psql, "-f", migration], env=env, text=True, capture_output=True)
            if result.returncode:
                raise RuntimeError(result.stderr)
        yield env, psql, run, sql
