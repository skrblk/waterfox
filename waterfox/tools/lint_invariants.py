#!/usr/bin/env python3
"""Static single-authority invariant linter for Waterfox (<120 LOC)."""
import argparse, pathlib, re, sys

SCAN_DIRS = (
    "waterfox", "browser/actors", "browser/base/content",
    "browser/components/extensions/parent", "browser/components/sessionstore",
    "browser/components/tabbrowser", "browser/modules",
    "services/sync/modules/engines", "tools/history-preservation",
    "tools/unloaded-close",
)
PRIVATE_TAB_ROOT_ALLOW = {
    "waterfox/browser/components/privatetab/PrivateTab.sys.mjs",
    "waterfox/browser/components/privatetab/test/browser/browser_privatetab.js",
    "waterfox/browser/components/settings/waterfoxTabs.mjs",
}
READFILESYNC_DEBT = {
    "browser/components/sessionstore/test/unit/session_boot_and_records.test.mjs": 3,
    "waterfox/browser/components/tabbrowser/test/unit/test_background_tab_deferral.mjs": 16,
    "waterfox/browser/components/tabbrowser/test/unit/test_core_mmb_and_ubo_popups.mjs": 6,
    "waterfox/browser/components/tabbrowser/test/unit/test_deferral_holes_and_crashed_tab_persistence.mjs": 4,
    "waterfox/browser/components/tabbrowser/test/unit/test_devtools_antidebug_and_query_workspaces.mjs": 5,
    "waterfox/browser/components/tabbrowser/test/unit/test_drag_group_positioning_and_perf.mjs": 6,
    "waterfox/browser/components/tabbrowser/test/unit/test_external_link_groups_and_custom_newtab_urlbar.mjs": 9,
    "waterfox/browser/components/tabbrowser/test/unit/test_group_policy_and_workspace_round2.mjs": 2,
    "waterfox/browser/components/tabbrowser/test/unit/test_nonblocking_groups_and_tree_placement.mjs": 6,
    "waterfox/browser/components/tabbrowser/test/unit/test_pinned_sticky_tab_scroll.mjs": 2,
    "waterfox/browser/components/tabbrowser/test/unit/test_tab_separators_ephemeral_groups_and_tree_restore.mjs": 4,
    "waterfox/browser/components/tabbrowser/test/unit/test_tree_ergonomics_colors_focus_and_reunite.mjs": 3,
    "waterfox/browser/components/tabbrowser/test/unit/test_undo_close_tree_restore_and_disable_switch.mjs": 6,
}
INDEXOF_DEBT = {}
RE_INDEXOF = re.compile(r"gBrowser\.tabs\)?\.indexOf\(")
RE_READFILE = re.compile(r"\breadFileSync\b")
RE_SPLICE = re.compile(r"gBrowser\.tabGroups\.splice\(")
RE_DESTRUCT_GROUP_TABS = re.compile(
    r"(?:removeTabs|closeTab|forget|export|copyAll|adoptTabGroup)\s*\([^)]*\bgroup\.tabs\b"
)

def is_test_path(rel: str) -> bool:
    return any(tok in rel for tok in ("/test/", "/tests/", "/harness/"))

def lint(root: pathlib.Path, report_debt: bool) -> int:
    errors, debt = [], []
    for sub in SCAN_DIRS:
        base = root / sub
        if not base.exists():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file() or p.suffix not in {".js", ".mjs", ".sys.mjs"}:
                continue
            rel = p.relative_to(root).as_posix()
            text = p.read_text(encoding="utf-8", errors="ignore")
            test_file = is_test_path(rel)
            if "waterfox-private-tab" in text and rel not in PRIVATE_TAB_ROOT_ALLOW:
                errors.append(f"[private-tab-attr] {rel}")
            if not test_file and RE_SPLICE.search(text):
                errors.append(f"[tabGroups-splice] {rel}")
            if test_file and p.suffix == ".mjs":
                n = len(RE_READFILE.findall(text))
                cap = READFILESYNC_DEBT.get(rel, 0)
                if n > cap:
                    errors.append(f"[readFileSync-mock] {rel}: {n} > baseline {cap}")
                elif n and report_debt:
                    debt.append(f"[debt:readFileSync] {rel}: {n}")
            if not test_file:
                n = len(RE_INDEXOF.findall(text))
                cap = INDEXOF_DEBT.get(rel, 0)
                if n > cap:
                    errors.append(f"[tabs-indexOf] {rel}: {n} > baseline {cap}")
                elif n and report_debt:
                    debt.append(f"[debt:tabs-indexOf] {rel}: {n}")
                for i, line in enumerate(text.splitlines(), 1):
                    if RE_DESTRUCT_GROUP_TABS.search(line) and "direct-tabs-only:" not in line:
                        errors.append(f"[destructive-group-tabs] {rel}:{i}")
    for d in debt:
        print(d)
    for e in errors:
        print(f"FAIL {e}", file=sys.stderr)
    print(f"lint_invariants: {'OK' if not errors else 'FAILED'} (errors={len(errors)}, debt={len(debt)})")
    return 1 if errors else 0

def main() -> int:
    ap = argparse.ArgumentParser(description="Static single-authority invariant linter.")
    ap.add_argument("root", nargs="?", default=str(pathlib.Path(__file__).resolve().parents[2]))
    ap.add_argument("--report-debt", action="store_true")
    args = ap.parse_args()
    return lint(pathlib.Path(args.root).resolve(), args.report_debt)

if __name__ == "__main__":
    raise SystemExit(main())
