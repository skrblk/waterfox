import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const serviceSource = await readFile(
  new URL("../TreeTabsService.sys.mjs", import.meta.url),
  "utf8"
);
const tabbrowserSource = await readFile(
  new URL("../../../../../browser/components/tabbrowser/content/tabbrowser.js", import.meta.url),
  "utf8"
);

function loadServiceTriggerPolicy() {
  const start = serviceSource.indexOf("_resolveTriggerPolicy(info, window) {");
  const end = serviceSource.indexOf("onTabOpened(tab, info = {}) {");
  assert.ok(start > 0 && end > start, "Expected _resolveTriggerPolicy slice");
  const slice = serviceSource.slice(start, end);
  const ctx = vm.createContext({
    PREF_AUTO_ATTACH_DUPLICATED: "dup",
    PREF_AUTO_ATTACH_CONTEXT_NEW_TAB: "ctx",
    PREF_AUTO_ATTACH_OPENED_FROM_EXTERNAL: "ext",
    PREF_AUTO_ATTACH_OPENED_WITH_OWNER: "own",
    PREF_AUTO_ATTACH_NEW_TAB_COMMAND: "new",
    PREF_AUTO_ATTACH_SAME_SITE_ORPHAN: "same",
    PREF_AUTO_ATTACH_OTHER: "other",
    getIntPref: (_p, fallback) => fallback,
  });
  return vm.runInContext(
    `({
      isActive: () => true,
      _getWindowForTab: () => ({}),
      _getSameSiteBase: () => null,
      getParent: () => null,
      _getStateForTab: () => ({ state: null }),
      getSubtreeEndAnchor: tab => tab._subtreeEnd || tab,
      ${slice}
    })`,
    ctx
  );
}

test("TreeTabsService trigger policy honors explicit root-end, child, and next-sibling placements", () => {
  const svc = loadServiceTriggerPolicy();
  const childEnd = { id: "child-end", _tPos: 4 };
  const parent = { id: "parent", _tPos: 2, pinned: false, _subtreeEnd: childEnd };
  const pinned = { id: "pinned", _tPos: 0, pinned: true };

  // Bottom + button: always root at end (mode 0, anchor null)
  const rootEnd = svc._resolveTriggerPolicy(
    { treePlacement: "root-end", currentTab: parent },
    {}
  );
  assert.equal(rootEnd.mode, 0);
  assert.equal(rootEnd.anchor, null);
  assert.equal(
    svc.getTriggerStripAnchor(null, parent, { treePlacement: "root-end" }),
    null
  );

  // Explicit child (New Child Tab / Duplicate as Child) -> mode 2, anchor = parent, strip after subtree
  const asChild = svc._resolveTriggerPolicy(
    { treePlacement: "child", anchor: parent, currentTab: parent },
    {}
  );
  assert.equal(asChild.mode, 2);
  assert.equal(asChild.anchor, parent);
  assert.equal(
    svc.getTriggerStripAnchor(parent, parent, { treePlacement: "child", anchor: parent }),
    childEnd
  );

  // Explicit next-sibling (New Sibling Tab / Duplicate as Sibling) -> mode 3, strip after subtree
  const asSibling = svc._resolveTriggerPolicy(
    { treePlacement: "next-sibling", anchor: parent, nextSiblingOf: parent },
    {}
  );
  assert.equal(asSibling.mode, 3);
  assert.equal(asSibling.anchor, parent);
  assert.equal(
    svc.getTriggerStripAnchor(null, parent, {
      treePlacement: "next-sibling",
      anchor: parent,
      nextSiblingOf: parent,
    }),
    childEnd
  );

  // Pinned anchor degrades safely to root-end
  assert.equal(
    svc._resolveTriggerPolicy({ treePlacement: "child", anchor: pinned }, {}).mode,
    0
  );
});

test("ungroupTab keeps first, middle, and last tabs in place without teleporting", () => {
  const start = tabbrowserSource.indexOf("    ungroupTab(tab) {");
  const end = tabbrowserSource.indexOf("    ungroupSplitView(splitView) {");
  assert.ok(start > 0 && end > start, "Expected ungroupTab slice");
  const methodSrc = tabbrowserSource.slice(start, end).replaceAll("this.#handleTabMove", "this.handleTabMove");

  function makeScenario(members) {
    const strip = [];
    const group = {
      id: "g1",
      noncontiguous: false,
      children: [...members],
      get tabsAndSplitViews() { return [...this.children]; },
      get nextElementSibling() {
        const idx = strip.indexOf(this);
        return idx >= 0 ? strip[idx + 1] || null : null;
      },
      _removeLogicalTab(tab) {
        this.children = this.children.filter(t => t !== tab);
        tab.group = null;
      },
    };
    let noncontig = false;
    Object.defineProperty(group, "noncontiguous", {
      get() { return noncontig; },
      set(v) {
        if (v && !noncontig) {
          noncontig = true;
          // Unwrap in place right after group header
          const idx = strip.indexOf(group);
          strip.splice(idx + 1, 0, ...this.children);
        }
      },
    });
    for (const m of members) {
      m.group = group;
    }
    const before = { id: "before", group: null };
    const after = { id: "after", group: null };
    strip.push(before, group, after);

    const tabContainer = {
      insertBefore(el, ref) {
        if (el.group && !el.group.noncontiguous) {
          el.group.children = el.group.children.filter(t => t !== el);
          el.group = null;
        }
        const cur = strip.indexOf(el);
        if (cur >= 0) strip.splice(cur, 1);
        const target = ref ? strip.indexOf(ref) : strip.length;
        strip.splice(target < 0 ? strip.length : target, 0, el);
      },
    };
    const visualOrder = () =>
      strip.flatMap(node =>
        node === group
          ? (group.noncontiguous ? [] : group.children.map(t => t.id))
          : [node.id]
      );
    const ctx = vm.createContext({ gBrowser: { tabContainer } });
    const host = vm.runInContext(
      `({ handleTabMove(_t, fn) { fn(); }, ${methodSrc} })`,
      ctx
    );
    return { host, group, visualOrder };
  }

  // Case 1: first tab stays right before the group (contiguous preserved!)
  {
    const t1 = { id: "t1" }, t2 = { id: "t2" }, t3 = { id: "t3" };
    const { host, group, visualOrder } = makeScenario([t1, t2, t3]);
    host.ungroupTab(t1);
    assert.deepEqual(visualOrder(), ["before", "t1", "t2", "t3", "after"]);
    assert.equal(group.noncontiguous, false);
    assert.equal(t1.group, null);
  }

  // Case 2: interior tab unwraps in place so visual strip order NEVER changes!
  {
    const t1 = { id: "t1" }, t2 = { id: "t2" }, t3 = { id: "t3" };
    const { host, group, visualOrder } = makeScenario([t1, t2, t3]);
    host.ungroupTab(t2);
    assert.deepEqual(visualOrder(), ["before", "t1", "t2", "t3", "after"]);
    assert.equal(group.noncontiguous, true);
    assert.equal(t2.group, null);
    assert.equal(t1.group, group);
    assert.equal(t3.group, group);
  }

  // Case 3: last tab stays right after the group (contiguous preserved!)
  {
    const t1 = { id: "t1" }, t2 = { id: "t2" }, t3 = { id: "t3" };
    const { host, group, visualOrder } = makeScenario([t1, t2, t3]);
    host.ungroupTab(t3);
    assert.deepEqual(visualOrder(), ["before", "t1", "t2", "t3", "after"]);
    assert.equal(group.noncontiguous, false);
    assert.equal(t3.group, null);
  }
});
