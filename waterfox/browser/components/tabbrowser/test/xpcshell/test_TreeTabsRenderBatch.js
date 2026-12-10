/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TreeTabsService } = ChromeUtils.importESModule(
  "resource:///modules/TreeTabsService.sys.mjs"
);
const { TreeTabsUI } = ChromeUtils.importESModule(
  "resource:///modules/TreeTabsUI.sys.mjs"
);

function createBatchFixture() {
  Services.prefs.setBoolPref(TREE_PREF_ENABLED, true);
  const win = createMockWindow();
  win.document = { getElementById() {} };
  const parent = createMockTab(win);
  const child = createMockTab(win);
  TreeTabsService.init(win);
  TreeTabsService.attachTab(child, parent);
  registerCleanupFunction(() => {
    TreeTabsUI._controllers.delete(win);
    TreeTabsService.uninit(win);
  });
  return { win, parent };
}

add_task(function test_bulk_commands_preserve_render_errors_without_replay() {
  for (const command of ["collapseAll", "expandAll"]) {
    const { win, parent } = createBatchFixture();
    if (command == "expandAll") {
      TreeTabsService.collapseSubtree(parent);
    }
    const nodes = TreeTabsService._windowStates.get(win).nodes;
    const originalValues = nodes.values;
    let passes = 0;
    nodes.values = function () {
      passes++;
      return originalValues.call(this);
    };
    const failure = new Error("final tree render failed");
    TreeTabsUI._controllers.set(win, {
      _withFinalTreeRender(callback) {
        callback();
        throw failure;
      },
    });

    Assert.throws(
      () => TreeTabsService[command](win),
      error => error === failure,
      `${command} preserves a render failure`
    );
    Assert.equal(passes, 1, `${command} traverses the model only once`);
    Assert.equal(
      TreeTabsService.isCollapsed(parent),
      command == "collapseAll",
      "The model change completed before the render failed"
    );
  }
});

add_task(function test_bulk_callback_failure_is_not_retried() {
  const { win, parent } = createBatchFixture();
  const nodes = TreeTabsService._windowStates.get(win).nodes;
  const originalValues = nodes.values;
  const failure = new Error("tree iteration failed");
  let passes = 0;
  nodes.values = function () {
    passes++;
    if (passes == 1) {
      throw failure;
    }
    return originalValues.call(this);
  };

  Assert.throws(
    () => TreeTabsService.collapseAll(win),
    error => error === failure,
    "A callback error reaches the caller even without a UI controller"
  );
  Assert.equal(passes, 1, "A failed callback is not retried outside the batch");
  Assert.ok(!TreeTabsService.isCollapsed(parent), "No retry mutates the model");
});

add_task(function test_failed_render_entry_does_not_run_the_command() {
  const { win, parent } = createBatchFixture();
  const failure = new Error("tree batch could not start");
  TreeTabsUI._controllers.set(win, {
    _withFinalTreeRender() {
      throw failure;
    },
  });
  Assert.throws(
    () => TreeTabsService.collapseAll(win),
    error => error === failure,
    "A batch entry failure is not treated as an unavailable UI module"
  );
  Assert.ok(!TreeTabsService.isCollapsed(parent), "No fallback changes the model");
});

add_task(function test_bulk_commands_work_without_a_ui_controller() {
  const { win, parent } = createBatchFixture();
  TreeTabsService.collapseAll(win);
  Assert.ok(TreeTabsService.isCollapsed(parent), "Collapse works without UI");
  TreeTabsService.expandAll(win);
  Assert.ok(!TreeTabsService.isCollapsed(parent), "Expand works without UI");
  delete win.document;
  TreeTabsService.collapseAll(win);
  Assert.ok(TreeTabsService.isCollapsed(parent), "Model-only windows still work");
});
