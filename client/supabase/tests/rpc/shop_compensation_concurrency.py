"""Run the SQL suite and overlapping RPCs on a disposable Unix-socket-only cluster."""
import select
import subprocess
import tempfile
import time
import sys

sys.dont_write_bytecode = True
from shop_fixture_db import HERE, disposable_database


def run_suite(directory):
    # Exercise historical automatic dispatch using the schema that permitted it.
    manual_migration = "20261204120000_manual_shop_refund.sql"
    with disposable_database(directory, before_migration=manual_migration) as (env, psql, run, sql):
        run(*psql, "-f", HERE / "shop_compensation.test.sql")
        run(*psql, "-f", HERE / "shop_voucher_notification.test.sql")
        run(*psql, "-f", HERE / "shop_refund_notification.test.sql")
        run(*psql, "-f", HERE / "shop_stripe_refund.test.sql")
        run(*psql, "-f", HERE / "reconcile_shop_stripe_refund.test.sql")
        for first, second in [("shop_code", "stripe_refund"), ("stripe_refund", "shop_code"),
                              ("shop_code", "shop_code"), ("shop_code", "edit_line"),
                              ("shop_code", "change_source"), ("shop_code", "deactivate"),
                              ("shop_code", "unassign"), ("shop_code", "close"),
                              ("confirm", "refuse"), ("refuse", "confirm"),
                              ("dispatch", "predispatch_refusal"), ("predispatch_refusal", "dispatch"),
                              ("observation", "certified_refusal"), ("certified_refusal", "observation"),
                              ("retry_after", "retry_after"), ("refresh", "stale_refresh"),
                              ("refresh", "stale_create"), ("create_observation", "stale_refresh")]:
            dossier = run(*psql, "-f", HERE / "_shop_compensation_fixture.sql",
                          "-c", "SELECT pg_temp.shop_fixture()", capture_output=True).stdout.strip()
            actor = sql(f"SELECT assigned_to FROM sav WHERE id={dossier}")
            reserve_first = f"SET ROLE service_role; SELECT reserve_shop_compensation({dossier}, '{first}', 19, {actor})->>'id'"
            if first in ("refresh", "create_observation"):
                operation = sql(f"SELECT reserve_shop_compensation({dossier}, 'stripe_refund', 19, {actor})->>'id'")
                charge = f"ch_{dossier}"
                refund = f"re_{dossier}"
                sql(f"SELECT start_shop_stripe_refund('{operation}', '{charge}')")
                observe = f"SELECT observe_shop_stripe_refund('{operation}', '{charge}', '{refund}', "
                sql(observe + "'pending')")
                version = sql(f"SELECT read_shop_stripe_refund({dossier}, {actor}, '{operation}')->>'observation_version'")
                refresh = f"SELECT reconcile_shop_stripe_refund({dossier}, {actor}, '{operation}', '{charge}', '{refund}', "
                actions = {
                    "refresh": refresh + f"'needs_action', {version})->>'id'",
                    "stale_refresh": refresh + f"'failed', {version})->>'id'",
                    "create_observation": observe + "'confirmed')->>'id'",
                    "stale_create": observe + "'confirmed')->>'id'",
                }
                holder_sql = f"SET ROLE service_role; {actions[first]}"
                waiter_sql = f"SET ROLE service_role; {actions[second]}"
            elif first == "retry_after":
                previous = sql(f"SELECT reserve_shop_compensation({dossier}, 'stripe_refund', 19, {actor})->>'id'")
                sql(f"SELECT refuse_unattempted_shop_stripe_refund('{previous}')")
                holder_sql = (f"SET ROLE service_role; SELECT reserve_shop_compensation({dossier}, "
                              f"'stripe_refund', 19, {actor}, '{previous}')->>'id'")
                waiter_sql = holder_sql
            elif first in ("dispatch", "predispatch_refusal", "observation", "certified_refusal"):
                operation = sql(f"SELECT reserve_shop_compensation({dossier}, 'stripe_refund', 19, {actor})->>'id'")
                if first in ("observation", "certified_refusal"):
                    sql(f"SELECT start_shop_stripe_refund('{operation}', 'ch_fixture')")
                actions = {
                    "observation": f"SELECT observe_shop_stripe_refund('{operation}', 'ch_fixture', 're_fixture', 'pending')->>'id'",
                    "certified_refusal": f"SELECT refuse_attempted_shop_stripe_refund('{operation}', 'ch_fixture')->>'id'",
                    "dispatch": f"SELECT start_shop_stripe_refund('{operation}', 'ch_fixture')->>'id'",
                    "predispatch_refusal": f"SELECT refuse_unattempted_shop_stripe_refund('{operation}')->>'id'",
                }
                holder_sql = f"SET ROLE service_role; {actions[first]}"
                waiter_sql = f"SET ROLE service_role; {actions[second]}"
            elif first in ("confirm", "refuse"):
                operation = sql(f"SELECT reserve_shop_compensation({dossier}, 'shop_code', 19, {actor})->>'id'")
                finalize = {
                    "confirm": f"SELECT confirm_shop_compensation('{operation}', 'TEST-{dossier}')->>'id'",
                    "refuse": f"SELECT refuse_shop_compensation('{operation}')->>'id'",
                }
                holder_sql = f"SET ROLE service_role; {finalize[first]}"
                waiter_sql = f"SET ROLE service_role; {finalize[second]}"
            else:
                holder_sql = reserve_first
                waiter_sql = {
                    "edit_line": f"UPDATE sav_lines SET qty_arbitrated=2 WHERE sav_id={dossier}",
                    "change_source": f"UPDATE sav SET invoice_source='pennylane' WHERE id={dossier}",
                    "close": f"UPDATE sav SET status='closed' WHERE id={dossier}",
                    "deactivate": f"UPDATE operators SET is_active=false WHERE id={actor}",
                    "unassign": f"UPDATE sav SET assigned_to=NULL WHERE id={dossier}",
                }.get(second, f"SET ROLE service_role; SELECT reserve_shop_compensation({dossier}, '{second}', 19, {actor})->>'id'")
            with subprocess.Popen(psql, env=env, text=True, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE) as holder:
                holder.stdin.write(f"BEGIN; {holder_sql};\n")
                holder.stdin.flush()
                if not select.select([holder.stdout], [], [], 5)[0]:
                    holder.kill()
                    raise AssertionError("First session timed out before returning its reservation")
                reservation_id = holder.stdout.readline().strip()
                assert reservation_id
                statement = f"SET application_name='reservation_waiter'; {waiter_sql}"
                with subprocess.Popen([*psql, "-c", statement], env=env, text=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE) as waiter:
                    try:
                        deadline = time.monotonic() + 5
                        while sql("SELECT count(*) FROM pg_stat_activity WHERE application_name = "
                                  "'reservation_waiter' AND cardinality(pg_blocking_pids(pid)) > 0") != '1':
                            if time.monotonic() >= deadline or waiter.poll() is not None:
                                raise AssertionError("Second session did not wait for the reservation")
                            time.sleep(0.03)
                    finally:
                        holder.communicate("COMMIT;\n", timeout=5)
                    output, error = waiter.communicate(timeout=5)
                    if first == second:
                        assert waiter.returncode == 0 and output.strip() == reservation_id
                    elif second in ("deactivate", "unassign"):
                        assert waiter.returncode == 0, error
                    else:
                        expected = {"stale_refresh": "SHOP_STRIPE_STALE_OBSERVATION",
                                    "stale_create": "SHOP_STRIPE_STALE_OBSERVATION",
                                    "edit_line": "SHOP_COMPENSATION_LINES_LOCKED",
                                    "refuse": "SHOP_COMPENSATION_ALREADY_CONFIRMED",
                                    "dispatch": "SHOP_STRIPE_TERMINAL",
                                    "observation": "SHOP_STRIPE_TERMINAL",
                                    "certified_refusal": "SHOP_STRIPE_REFUND_ALREADY_OBSERVED",
                                    "predispatch_refusal": "SHOP_STRIPE_ALREADY_ATTEMPTED",
                                    "confirm": "SHOP_COMPENSATION_ALREADY_REFUSED",
                                    "close": "SHOP_COMPENSATION_PENDING",
                                    "change_source": "SHOP_COMPENSATION_IDENTITY_LOCKED"}
                        assert waiter.returncode != 0 and expected.get(second, "SHOP_COMPENSATION_CONFLICT") in error
            if first in ("refresh", "create_observation"):
                status = "confirmed" if first == "create_observation" else "needs_action"
                assert sql(f"SELECT get_shop_compensation({dossier})->>'status'") == status
                print(f"{first} + {second}: stale provider response rejected")
                continue
            if first == "retry_after":
                assert reservation_id != previous
                assert sql(f"SELECT count(*) FROM shop_compensation_private.reservations WHERE sav_id={dossier}") == "2"
                print("Concurrent intentional retries created one successor for the failed reservation")
                continue
            if first in ("observation", "certified_refusal"):
                expected_status = "pending" if first == "observation" else "refused"
                assert sql(f"SELECT get_shop_compensation({dossier})->>'status'") == expected_status
                print(f"{first} + {second}: recorded outcome protected against contradictory evidence")
                continue
            if first in ("dispatch", "predispatch_refusal"):
                expected_status = "reserved" if first == "dispatch" else "refused"
                assert sql(f"SELECT get_shop_compensation({dossier})->>'status'") == expected_status
                print(f"{first} + {second}: dispatch and pre-dispatch refusal are mutually exclusive")
                continue
            if first in ("confirm", "refuse"):
                expected_status = "confirmed" if first == "confirm" else "refused"
                assert sql(f"SELECT get_shop_compensation({dossier})->>'status'") == expected_status
                print(f"{first} + {second}: only the first terminal outcome was stored")
                continue
            retry = f"SET ROLE service_role; SELECT reserve_shop_compensation({dossier}, '{first}', 19, {actor})"
            if second in ("deactivate", "unassign"):
                denied = subprocess.run([*psql, "-c", retry], env=env, text=True, capture_output=True)
                assert denied.returncode != 0 and "SHOP_COMPENSATION_FORBIDDEN" in denied.stderr
                retry = f"SET ROLE service_role; SELECT get_shop_compensation({dossier})"
            assert sql(retry + "->>'id'") == reservation_id
            ref = f"TEST-{dossier}"
            if first == "stripe_refund":
                ref = f"re_{dossier}"
                sql(f"SET ROLE service_role; SELECT start_shop_stripe_refund('{reservation_id}', 'ch_fixture')")
                sql(f"SET ROLE service_role; SELECT observe_shop_stripe_refund('{reservation_id}', 'ch_fixture', '{ref}', 'confirmed')")
            else:
                sql(f"SET ROLE service_role; SELECT confirm_shop_compensation('{reservation_id}', '{ref}')")
            assert sql(retry + "->>'external_reference'") == ref
            print(f"{first} + {second}: serialization, replay and reference recovery passed")

        for migration in sorted((HERE.parents[1] / "migrations").glob("*.sql")):
            if migration.name >= manual_migration:
                run(*psql, "-f", migration)
        run(*psql, "-f", HERE / "manual_shop_refund.test.sql")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="shop-rpc-", dir="/tmp") as directory:
        run_suite(directory)
