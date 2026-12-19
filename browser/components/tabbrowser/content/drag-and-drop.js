/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// Wrap in a block to prevent leaking to window scope.
{
  const isTab = element => gBrowser.isTab(element);
  const isTabGroupLabel = element => gBrowser.isTabGroupLabel(element);
  const isSplitViewWrapper = element => gBrowser.isSplitViewWrapper(element);

  /**
   * The elements in the tab strip from `this.dragAndDropElements` that contain
   * logical information are:
   *
   * - <tab> (.tabbrowser-tab)
   * - <tab-group> label element (.tab-group-label)
   * - <tab-split-view-wrapper>
   *
   * The elements in the tab strip that contain the space inside of the <tabs>
   * element are:
   *
   * - <tab> (.tabbrowser-tab)
   * - <tab-group> label element wrapper (.tab-group-label-container)
   * - <tab-split-view-wrapper>
   *
   * When working with tab strip items, if you need logical information, you
   * can get it directly, e.g. `element.elementIndex` or `element._tPos`. If
   * you need spatial information like position or dimensions, then you should
   * call this function. For example, `elementToMove(element).getBoundingClientRect()`
   * or `elementToMove(element).style.top`.
   *
   * @param {MozTabbrowserTab|typeof MozTabbrowserTabGroup.labelElement} element
   * @returns {MozTabbrowserTab|vbox}
   */
  const elementToMove = element => {
    if (isTab(element) || isSplitViewWrapper(element)) {
      return element;
    }
    if (isTabGroupLabel(element)) {
      return element.closest(".tab-group-label-container");
    }
    throw new Error(`Element "${element.tagName}" is not expected to move`);
  };

  window.TabDragAndDrop = class {
    #dragTime = 0;
    #pinnedDropIndicatorTimeout = null;
    // What this window has seen of the tab drag that started in it: where the
    // pointer last was, and whether the drag has left the window.
    #tabDragSeen = null;
    #styledDragElements = new Set();
    #styledDragDocument = null;
    #shiftedDragElements = new Set();
    #activeGroupTarget = null;
    #lastDragOverGroupColor = undefined;
    #dragOverRafId = null;
    #pendingDragOver = null;
    #dragScrollCleanup = null;
    #dragScrollDirty = false;
    #groupNestDwell = null;
    #groupNestPreviewGroup = null;

    constructor(tabbrowserTabs) {
      this._tabbrowserTabs = tabbrowserTabs;
    }

    init() {
      this._pinnedDropIndicator = document.getElementById(
        "pinned-drop-indicator"
      );
      this._dragToPinPromoCard = document.getElementById(
        "drag-to-pin-promo-card"
      );
      this._tabDropIndicator = this._tabbrowserTabs.querySelector(
        ".tab-drop-indicator"
      );
    }

    // Event handlers

    handle_dragstart(event) {
      if (this._tabbrowserTabs._isCustomizing) {
        return;
      }

      let tab = this._getDragTarget(event, { findClosestTarget: false });
      if (!tab) {
        return;
      }
      if (tab.splitview) {
        tab = tab.splitview;
      }

      this._tabbrowserTabs.previewPanel?.deactivate(null, { force: true });
      this.startTabDrag(event, tab);
    }

    handle_dragover(event) {
      var dropEffect = this.getDropEffectForTabDrag(event);

      var ind = this._tabDropIndicator;
      if (dropEffect == "" || dropEffect == "none") {
        ind.hidden = true;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (dropEffect == "link" && event.dataTransfer) {
        const allowed = event.dataTransfer.effectAllowed;
        if (
          allowed &&
          !["all", "uninitialized", "link", "copyLink", "linkMove"].includes(
            allowed
          )
        ) {
          event.dataTransfer.dropEffect = allowed.includes("copy")
            ? "copy"
            : "move";
        }
      }

      var arrowScrollbox = this._tabbrowserTabs.arrowScrollbox;

      // autoscroll the tab strip if we drag over the scroll
      // buttons, even if we aren't dragging a tab, but then
      // return to avoid drawing the drop indicator
      var pixelsToScroll = 0;
      if (this._tabbrowserTabs.overflowing) {
        switch (event.originalTarget) {
          case arrowScrollbox._scrollButtonUp:
            pixelsToScroll = arrowScrollbox.scrollIncrement * -1;
            break;
          case arrowScrollbox._scrollButtonDown:
            pixelsToScroll = arrowScrollbox.scrollIncrement;
            break;
        }
        if (pixelsToScroll) {
          arrowScrollbox.scrollByPixels(
            (this._rtlMode ? -1 : 1) * pixelsToScroll,
            true
          );
          this.#dragScrollDirty = true;
        }
      }

      let draggedTab = event.dataTransfer.mozGetDataAt(TAB_DROP_TYPE, 0);
      if (
        (dropEffect == "move" || dropEffect == "copy") &&
        document == draggedTab.ownerDocument &&
        !draggedTab._dragData.fromTabList
      ) {
        ind.hidden = true;
        if (this.#isAnimatingMoveTogetherSelectedTabs()) {
          // Wait for moving selected tabs together animation to finish.
          return;
        }
        this.finishMoveTogetherSelectedTabs(draggedTab);
        this._updateTabStylesOnDrag(draggedTab, dropEffect);
        // Collapsing the tab group needs to occur after the non dragged tab widths
        // have had their maxWidth to their current width by _updateTabStylesOnDrag.
        // This is to avoid the dragged tab label container being positioned incorrectly.
        if (
          draggedTab._dragData.expandGroupOnDrop &&
          !draggedTab.group.collapsed
        ) {
          draggedTab.group.collapsed = true;
        }

        if (dropEffect == "move") {
          this.#setMovingTabMode(true);

          // Pinned tabs in expanded vertical mode are on a grid format and require
          // different logic to drag and drop.
          if (this._tabbrowserTabs.isContainerVerticalPinnedGrid(draggedTab)) {
            this._animateExpandedPinnedTabMove(event);
            return;
          }
          const canCoalesce =
            this._tabbrowserTabs.verticalMode &&
            !pixelsToScroll &&
            event.isTrusted !== false &&
            typeof window.requestAnimationFrame === "function";
          if (canCoalesce && this.#dragOverRafId !== null) {
            this.#pendingDragOver = this.#snapshotDragEvent(event, draggedTab);
            return;
          }
          this._animateTabMove(event);
          window.TreeTabsDnD?.updateDragOver?.(this._tabbrowserTabs, event);
          if (canCoalesce) {
            this.#scheduleDragOverFrame();
          }
          return;
        }
      }

      this.#cancelPendingDragOver();
      this.finishAnimateTabMove();

      if (dropEffect == "link") {
        if (
          this._tabbrowserTabs.verticalMode &&
          window.TreeTabsDnD?._isEnabled?.(this._tabbrowserTabs)
        ) {
          ind.hidden = true;
          window.TreeTabsDnD.updateDragOver(this._tabbrowserTabs, event);
          return;
        }
        let target = this._getDragTarget(event, {
          ignoreSides: true,
        });
        if (target) {
          if (!this.#dragTime) {
            this.#dragTime = Date.now();
          }
          let overGroupLabel = isTabGroupLabel(target);
          if (
            Date.now() >=
            this.#dragTime +
              Services.prefs.getIntPref(
                overGroupLabel
                  ? "browser.tabs.dragDrop.expandGroup.delayMS"
                  : "browser.tabs.dragDrop.selectTab.delayMS"
              )
          ) {
            if (overGroupLabel) {
              target.group.collapsed = false;
            } else {
              this._tabbrowserTabs.selectedItem = target;
            }
          }
          if (isTab(target)) {
            // Dropping on the target tab would replace the loaded page rather
            // than opening a new tab, so hide the drop indicator.
            ind.hidden = true;
            return;
          }
        }
      }

      if (
        this._tabbrowserTabs.verticalMode &&
        window.TreeTabsDnD?._isEnabled?.(this._tabbrowserTabs) &&
        !draggedTab?.pinned &&
        !this._tabbrowserTabs.pinnedTabsContainer?.contains(event.target)
      ) {
        ind.hidden = true;
        window.TreeTabsDnD.updateDragOver(this._tabbrowserTabs, event);
        return;
      }

      var rect = arrowScrollbox.getBoundingClientRect();
      var newMargin;
      if (pixelsToScroll) {
        // if we are scrolling, put the drop indicator at the edge
        // so that it doesn't jump while scrolling
        let scrollRect = arrowScrollbox.scrollClientRect;
        let minMargin = this._tabbrowserTabs.verticalMode
          ? scrollRect.top - rect.top
          : scrollRect.left - rect.left;
        let maxMargin = this._tabbrowserTabs.verticalMode
          ? Math.min(minMargin + scrollRect.height, scrollRect.bottom)
          : Math.min(minMargin + scrollRect.width, scrollRect.right);
        if (this._rtlMode) {
          [minMargin, maxMargin] = [
            this._tabbrowserTabs.clientWidth - maxMargin,
            this._tabbrowserTabs.clientWidth - minMargin,
          ];
        }
        newMargin = pixelsToScroll > 0 ? maxMargin : minMargin;
      } else {
        let newIndex = this._getDropIndex(event);
        if (
          (isSplitViewWrapper(draggedTab) || isTabGroupLabel(draggedTab)) &&
          newIndex < gBrowser.pinnedTabCount
        ) {
          newIndex = gBrowser.pinnedTabCount;
        }
        let children = this._tabbrowserTabs.dragAndDropElements;
        if (newIndex == children.length) {
          let itemRect = children.at(-1).getBoundingClientRect();
          if (this._tabbrowserTabs.verticalMode) {
            newMargin = itemRect.bottom - rect.top;
          } else if (this._rtlMode) {
            newMargin = rect.right - itemRect.left;
          } else {
            newMargin = itemRect.right - rect.left;
          }
        } else {
          let itemRect = children[newIndex].getBoundingClientRect();
          if (this._tabbrowserTabs.verticalMode) {
            newMargin = itemRect.top - rect.top;
          } else if (this._rtlMode) {
            newMargin = rect.right - itemRect.right;
          } else {
            newMargin = itemRect.left - rect.left;
          }
        }
      }

      ind.hidden = false;
      newMargin += this._tabbrowserTabs.verticalMode
        ? ind.clientHeight
        : ind.clientWidth / 2;
      if (this._rtlMode) {
        newMargin *= -1;
      }
      ind.style.transform = this._tabbrowserTabs.verticalMode
        ? "translateY(" + Math.round(newMargin) + "px)"
        : "translateX(" + Math.round(newMargin) + "px)";
    }

    // eslint-disable-next-line complexity
    handle_drop(event) {
      this.#flushPendingDragOver();
      var dt = event.dataTransfer;
      var dropEffect = dt.dropEffect;
      var draggedTab;
      let movingTabs;
      let animatedTabs = [];
      let treeDropState = null;
      /** @type {TabMetricsContext} */
      const dropMetricsContext = gBrowser.TabMetrics.userTriggeredContext(
        gBrowser.TabMetrics.METRIC_SOURCE.DRAG_AND_DROP
      );
      if (dt.mozTypesAt(0)[0] == TAB_DROP_TYPE) {
        // tab copy or move
        draggedTab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
        // not our drop then
        if (!draggedTab) {
          return;
        }
        movingTabs = draggedTab._dragData.movingTabs;
        draggedTab.container.tabDragAndDrop.finishMoveTogetherSelectedTabs(
          draggedTab
        );

        animatedTabs = movingTabs.filter(item => {
          const element = elementToMove(item);
          return (
            element.hasAttribute("dragtarget") &&
            element.getBoundingClientRect().height
          );
        });
        treeDropState = window.TreeTabsDnD?.prepareDrop?.(
          this._tabbrowserTabs,
          event,
          { draggedTab, movingTabs, dropEffect }
        );
        if (Array.isArray(treeDropState?.movingTabs)) {
          movingTabs = treeDropState.movingTabs;
        }
      }

      if (this._rtlMode) {
        // In `startTabDrag` we reverse the moving tabs order to handle
        // positioning and animation. For drop, we require the original
        // order, so reverse back.
        movingTabs?.reverse();
        animatedTabs.reverse();
      }

      let overPinnedDropIndicator =
        this._pinnedDropIndicator.hasAttribute("visible") &&
        this._pinnedDropIndicator.hasAttribute("interactive");
      this._resetTabsAfterDrop(draggedTab?.ownerDocument);

      this._tabDropIndicator.hidden = true;
      event.stopPropagation();
      if (draggedTab && dropEffect == "copy") {
        let duplicatedDraggedTab;
        let duplicatedTabs = [];
        let dropTarget =
          this._tabbrowserTabs.dragAndDropElements[this._getDropIndex(event)];
        for (let tab of movingTabs) {
          let duplicatedTab = gBrowser.duplicateTab(tab);
          duplicatedTabs.push(duplicatedTab);
          if (tab == draggedTab) {
            duplicatedDraggedTab = duplicatedTab;
          }
        }
        gBrowser.moveTabsBefore(duplicatedTabs, dropTarget, dropMetricsContext);
        if (draggedTab.container != this._tabbrowserTabs || event.shiftKey) {
          this._tabbrowserTabs.selectedItem = duplicatedDraggedTab;
        }
      } else if (draggedTab && draggedTab.container == this._tabbrowserTabs) {
        let oldTranslateX = Math.round(draggedTab._dragData.translateX);
        let oldTranslateY = Math.round(draggedTab._dragData.translateY);
        let tabWidth = Math.round(draggedTab._dragData.tabWidth);
        let tabHeight = Math.round(draggedTab._dragData.tabHeight);
        let translateOffsetX = oldTranslateX % tabWidth;
        let translateOffsetY = oldTranslateY % tabHeight;
        let newTranslateX = oldTranslateX - translateOffsetX;
        let newTranslateY = oldTranslateY - translateOffsetY;
        let isPinned = draggedTab.pinned;
        let numPinned = gBrowser.pinnedTabCount;
        let tabs = this._tabbrowserTabs.dragAndDropElements.slice(
          isPinned ? 0 : numPinned,
          isPinned ? numPinned : undefined
        );

        if (this._tabbrowserTabs.isContainerVerticalPinnedGrid(draggedTab)) {
          // Update both translate axis for pinned vertical expanded tabs
          if (oldTranslateX > 0 && translateOffsetX > tabWidth / 2) {
            newTranslateX += tabWidth;
          } else if (oldTranslateX < 0 && -translateOffsetX > tabWidth / 2) {
            newTranslateX -= tabWidth;
          }
          if (oldTranslateY > 0 && translateOffsetY > tabHeight / 2) {
            newTranslateY += tabHeight;
          } else if (oldTranslateY < 0 && -translateOffsetY > tabHeight / 2) {
            newTranslateY -= tabHeight;
          }
        } else {
          let size = this._tabbrowserTabs.verticalMode ? "height" : "width";
          let screenAxis = this._tabbrowserTabs.verticalMode
            ? "screenY"
            : "screenX";
          let tabSize = this._tabbrowserTabs.verticalMode
            ? tabHeight
            : tabWidth;
          let firstTab = tabs[0];
          let lastTab = tabs.at(-1);
          let animationTabs = animatedTabs.length ? animatedTabs : [draggedTab];
          let lastMovingTabScreen = animationTabs.at(-1)[screenAxis];
          let firstMovingTabScreen = animationTabs[0][screenAxis];
          let startBound = firstTab[screenAxis] - firstMovingTabScreen;
          let endBound =
            lastTab[screenAxis] +
            window.windowUtils.getBoundsWithoutFlushing(lastTab)[size] -
            (lastMovingTabScreen + tabSize);
          if (this._tabbrowserTabs.verticalMode) {
            newTranslateY = Math.min(
              Math.max(oldTranslateY, startBound),
              endBound
            );
          } else {
            newTranslateX = RTL_UI
              ? Math.min(Math.max(oldTranslateX, endBound), startBound)
              : Math.min(Math.max(oldTranslateX, startBound), endBound);
          }
        }

        let {
          dropElement,
          dropBefore,
          shouldCreateGroupOnDrop,
          shouldDropIntoCollapsedTabGroup,
          fromTabList,
          groupNestTarget,
          targetGroup,
        } = draggedTab._dragData;

        if (
          isTabGroupLabel(draggedTab) &&
          groupNestTarget &&
          groupNestTarget.isConnected &&
          groupNestTarget !== draggedTab.group &&
          !draggedTab.group.descendantGroups.includes(groupNestTarget)
        ) {
          this.finishAnimateTabMove();
          this._setIsDraggingTabGroup(draggedTab.group, false);
          this._expandGroupOnDrop(draggedTab);
          draggedTab.group.nestIntoGroup(groupNestTarget);
          window.TreeTabsDnD?.afterSameWindowDrop?.(
            this._tabbrowserTabs,
            event,
            { draggedTab, dropEffect, state: treeDropState }
          );
          for (let tab of this._tabbrowserTabs.dragAndDropElements) {
            delete tab.currentIndex;
          }
          delete draggedTab._dragData;
          return;
        }

        if (
          isTabGroupLabel(draggedTab) &&
          treeDropState?.groupAttachTab?.isConnected &&
          !treeDropState.groupAttachTab.closing
        ) {
          this.finishAnimateTabMove();
          this._setIsDraggingTabGroup(draggedTab.group, false);
          this._expandGroupOnDrop(draggedTab);
          draggedTab.group.attachUnderTab(treeDropState.groupAttachTab);
          window.TreeTabsDnD?.afterSameWindowDrop?.(
            this._tabbrowserTabs,
            event,
            { draggedTab, dropEffect, state: treeDropState }
          );
          for (let tab of this._tabbrowserTabs.dragAndDropElements) {
            delete tab.currentIndex;
          }
          delete draggedTab._dragData;
          return;
        }

        let dropIndex;
        let directionForward = false;
        if (fromTabList) {
          dropIndex = this._getDropIndex(event);
          if (dropIndex && dropIndex > movingTabs[0].elementIndex) {
            directionForward = true;
            if (!isSplitViewWrapper(movingTabs[0])) {
              dropIndex--;
            }
          }
        } else if (
          (draggedTab.currentIndex ?? draggedTab.elementIndex) >
          (tabs[tabs.length - 1].currentIndex ??
            tabs[tabs.length - 1].elementIndex)
        ) {
          // There is a case where the currentIndex could be greater than the last item's in
          // the container. If this is the case, dropIndex needs to be set to the last item's
          // elementIndex to ensure the draggedTab/s are dropped in the last position.
          dropIndex = tabs[tabs.length - 1].elementIndex;
        }

        const dragToPinTargets = [
          this._tabbrowserTabs.pinnedTabsContainer,
          this._dragToPinPromoCard,
        ];
        let shouldPin =
          movingTabs.some(t => isTab(t)) &&
          !draggedTab.pinned &&
          (overPinnedDropIndicator ||
            dragToPinTargets.some(el => el.contains(event.target)));
        let shouldUnpin =
          isTab(draggedTab) &&
          draggedTab.pinned &&
          this._tabbrowserTabs.arrowScrollbox.contains(event.target);

        let dropIntoNoncontiguousGroupLabel =
          isTabGroupLabel(dropElement) &&
          dropElement.group.noncontiguous &&
          (!!draggedTab._dragData?.dropIntoNoncontiguousGroupLabel ||
            !dropBefore);
        let shouldTranslate =
          !gReduceMotion &&
          !shouldCreateGroupOnDrop &&
          !shouldDropIntoCollapsedTabGroup &&
          !dropIntoNoncontiguousGroupLabel &&
          !isTabGroupLabel(draggedTab) &&
          !isSplitViewWrapper(draggedTab) &&
          !shouldPin &&
          !shouldUnpin;
        if (this._tabbrowserTabs.isContainerVerticalPinnedGrid(draggedTab)) {
          shouldTranslate &&=
            (oldTranslateX && oldTranslateX != newTranslateX) ||
            (oldTranslateY && oldTranslateY != newTranslateY);
        } else if (this._tabbrowserTabs.verticalMode) {
          shouldTranslate &&= oldTranslateY && oldTranslateY != newTranslateY;
        } else {
          shouldTranslate &&= oldTranslateX && oldTranslateX != newTranslateX;
        }

        let finishTreeDrop = () => {
          window.TreeTabsDnD?.afterSameWindowDrop?.(
            this._tabbrowserTabs,
            event,
            { draggedTab, dropEffect, state: treeDropState }
          );
        };

        let moveTabs = () => {
          if (dropIndex !== undefined) {
            for (let tab of movingTabs) {
              if (fromTabList && isSplitViewWrapper(tab)) {
                const dropTarget =
                  this._tabbrowserTabs.dragAndDropElements[dropIndex];
                gBrowser.moveTabBefore(tab, dropTarget, dropMetricsContext);
              } else {
                gBrowser.moveTabTo(
                  tab,
                  { elementIndex: dropIndex },
                  dropMetricsContext
                );
                if (!directionForward) {
                  dropIndex++;
                }
              }
            }
          } else if (dropElement && dropBefore) {
            gBrowser.moveTabsBefore(
              movingTabs,
              dropElement,
              dropMetricsContext
            );
          } else if (dropElement && dropBefore != undefined) {
            gBrowser.moveTabsAfter(movingTabs, dropElement, dropMetricsContext);
          }

          if (
            targetGroup?.isConnected &&
            !shouldPin &&
            !shouldUnpin &&
            !isTabGroupLabel(draggedTab)
          ) {
            const missingFromGroup = movingTabs.filter(item =>
              isSplitViewWrapper(item)
                ? item.tabs.some(t => t.group != targetGroup)
                : item.group != targetGroup
            );
            if (missingFromGroup.length) {
              targetGroup.addTabs(missingFromGroup, dropMetricsContext);
            }
          }

          if (isTabGroupLabel(draggedTab)) {
            this._setIsDraggingTabGroup(draggedTab.group, false);
            this._expandGroupOnDrop(draggedTab);
            if (
              draggedTab.group.parentGroup &&
              (!dropElement ||
                (dropElement !== draggedTab.group.parentGroup &&
                  dropElement?.group !== draggedTab.group.parentGroup &&
                  !draggedTab.group.parentGroup.descendantGroups.includes(
                    dropElement?.group || dropElement
                  )))
            ) {
              draggedTab.group.parentGroupId = null;
            }
          }

          finishTreeDrop();
        };

        if (shouldPin || shouldUnpin) {
          for (let item of movingTabs) {
            if (shouldPin && isTab(item)) {
              gBrowser.pinTab(item, {
                telemetrySource:
                  gBrowser.TabMetrics.METRIC_SOURCE.DRAG_AND_DROP,
              });
            } else if (shouldUnpin) {
              gBrowser.unpinTab(item);
            }
          }
        }

        if (shouldTranslate) {
          let translationPromises = [];
          // Tree descendants added at drop time were not animated; hidden ones
          // cannot dispatch transitionend at all.
          for (let item of animatedTabs) {
            item = elementToMove(item);
            let translationPromise = new Promise(resolve => {
              item.toggleAttribute("tabdrop-samewindow", true);
              item.style.transform = `translate(${newTranslateX}px, ${newTranslateY}px)`;
              let postTransitionCleanup = () => {
                item.removeAttribute("tabdrop-samewindow");
                resolve();
              };
              if (gReduceMotion) {
                postTransitionCleanup();
              } else {
                let onTransitionEnd = transitionendEvent => {
                  if (
                    transitionendEvent.propertyName != "transform" ||
                    transitionendEvent.originalTarget != item
                  ) {
                    return;
                  }
                  item.removeEventListener("transitionend", onTransitionEnd);

                  postTransitionCleanup();
                };
                item.addEventListener("transitionend", onTransitionEnd);
              }
            });
            translationPromises.push(translationPromise);
          }
          Promise.all(translationPromises).then(() => {
            this.finishAnimateTabMove();
            moveTabs();
          });
        } else {
          this.finishAnimateTabMove();
          if (shouldCreateGroupOnDrop) {
            // This makes the tab group contents reflect the visual order of
            // the tabs right before dropping.
            let tabsInGroup = dropBefore
              ? [...movingTabs, dropElement]
              : [dropElement, ...movingTabs];
            gBrowser.addTabGroup(tabsInGroup, {
              insertBefore: dropElement,
              isUserTriggered: true,
              color: draggedTab._dragData.tabGroupCreationColor,
              telemetryUserCreateSource: "drag",
            });
            finishTreeDrop();
          } else if (
            (shouldDropIntoCollapsedTabGroup ||
              dropIntoNoncontiguousGroupLabel) &&
            isTabGroupLabel(dropElement) &&
            (isTab(draggedTab) || isSplitViewWrapper(draggedTab))
          ) {
            // If the dragged tab is the active tab in a collapsed tab group
            // and the user dropped it onto the label of its tab group, leave
            // the dragged tab where it was. Otherwise, drop it into the target
            // tab group; for scattered groups, move the dragged items right
            // under the group header while leaving existing members in place.
            const hasOutsideMember = movingTabs.some(item =>
              isSplitViewWrapper(item)
                ? item.tabs.some(t => t.group != dropElement.group)
                : item.group != dropElement.group
            );
            if (dropIntoNoncontiguousGroupLabel) {
              if (!dropElement.group.collapsed || hasOutsideMember) {
                const movingSet = new Set(movingTabs);
                const firstMember =
                  dropElement.group.tabsAndSplitViews.find(
                    el => !movingSet.has(el)
                  ) || null;
                if (firstMember) {
                  gBrowser.moveTabsBefore(
                    movingTabs,
                    firstMember,
                    dropMetricsContext
                  );
                } else {
                  gBrowser.moveTabsAfter(
                    movingTabs,
                    dropElement.group,
                    dropMetricsContext
                  );
                }
                if (hasOutsideMember) {
                  dropElement.group.addTabs(movingTabs, dropMetricsContext);
                }
              }
            } else if (hasOutsideMember) {
              dropElement.group.addTabs(movingTabs, dropMetricsContext);
            }
            finishTreeDrop();
          } else {
            moveTabs();
            this._tabbrowserTabs._notifyBackgroundTab(movingTabs.at(-1));
          }
        }
      } else if (isTabGroupLabel(draggedTab)) {
        const dropIndex = this._getDropIndex(event);
        const droppedIntoPinnedArea = dropIndex < gBrowser.pinnedTabCount;
        gBrowser.adoptTabGroup(draggedTab.group, {
          elementIndex: droppedIntoPinnedArea
            ? gBrowser.pinnedTabCount
            : dropIndex,
        });
      } else if (draggedTab) {
        // Move the tabs into this window. To avoid multiple tab-switches in
        // the original window, the selected tab should be adopted last.
        const cwPlacement = treeDropState?.crossWindowPlacement;
        const targetGroup =
          cwPlacement && "targetGroup" in cwPlacement
            ? cwPlacement.targetGroup
            : this._getDragTarget(event, {
                ignoreSides: true,
              })?.group;
        const dropIndex = this._getDropIndex(event);
        let newIndex = dropIndex;
        let selectedTab;
        let indexForSelectedTab;
        let unpinnedSplitViews = [];
        const adoptedTabMap = new Map();
        for (let i = 0; i < movingTabs.length; ++i) {
          const tab = movingTabs[i];
          if (tab.selected) {
            selectedTab = tab;
            indexForSelectedTab = newIndex;
          } else if (isSplitViewWrapper(tab)) {
            const oldSplitTabs = tab.tabs.slice();
            const droppedIntoPinnedArea = dropIndex < gBrowser.pinnedTabCount;
            const newSplitView = gBrowser.adoptSplitView(tab, {
              elementIndex: droppedIntoPinnedArea
                ? gBrowser.pinnedTabCount
                : newIndex,
              selectTab: true,
            });
            if (newSplitView) {
              for (let index = 0; index < oldSplitTabs.length; index++) {
                const adoptedTab = newSplitView.tabs[index];
                if (adoptedTab) {
                  adoptedTabMap.set(oldSplitTabs[index], adoptedTab);
                }
              }
              if (droppedIntoPinnedArea) {
                unpinnedSplitViews.push(newSplitView);
              } else {
                ++newIndex;
              }
            }
          } else if (isTab(tab)) {
            const newTab = gBrowser.adoptTab(tab, {
              elementIndex: newIndex,
              selectTab: tab == draggedTab,
            });
            if (newTab) {
              adoptedTabMap.set(tab, newTab);
              ++newIndex;
            }
          }
        }
        if (selectedTab) {
          const newTab = gBrowser.adoptTab(selectedTab, {
            elementIndex: indexForSelectedTab,
            selectTab: selectedTab == draggedTab,
          });
          if (newTab) {
            adoptedTabMap.set(selectedTab, newTab);
            ++newIndex;
          }
        }

        if (targetGroup && adoptedTabMap.size) {
          targetGroup.addTabs(
            Array.from(adoptedTabMap.values()).sort(
              (a, b) => a._tPos - b._tPos
            ),
            dropMetricsContext
          );
        }

        window.TreeTabsDnD?.afterCrossWindowDrop?.(
          this._tabbrowserTabs,
          event,
          {
            draggedTab,
            dropEffect,
            adoptedTabMap,
            state: treeDropState,
          }
        );

        if (movingTabs.length > 1) {
          // Restore tab selection
          let firstElement =
            this._tabbrowserTabs.dragAndDropElements[dropIndex];
          let firstTab = isSplitViewWrapper(firstElement)
            ? firstElement.tabs.at(0)
            : firstElement;
          let lastElement =
            this._tabbrowserTabs.dragAndDropElements[newIndex - 1];
          let lastTab = isSplitViewWrapper(lastElement)
            ? lastElement.tabs.at(-1)
            : lastElement;
          if (
            !(isSplitViewWrapper(firstElement) && firstElement == lastElement)
          ) {
            gBrowser.addRangeToMultiSelectedTabs(firstTab, lastTab);
          }
          if (unpinnedSplitViews.length) {
            let firstUnpinnedSplitView =
              this._tabbrowserTabs.dragAndDropElements[gBrowser.pinnedTabCount];
            let lastUnpinnedSplitView =
              this._tabbrowserTabs.dragAndDropElements[
                gBrowser.pinnedTabCount + unpinnedSplitViews.length - 1
              ];
            gBrowser.addRangeToMultiSelectedTabs(
              firstUnpinnedSplitView.tabs.at(0),
              lastUnpinnedSplitView.tabs.at(-1)
            );
          }
        }
      } else {
        // Pass true to disallow dropping javascript: or data: urls
        let links;
        try {
          links = Services.droppedLinkHandler.dropLinks(event, true);
        } catch (ex) {}

        if (!links || links.length === 0) {
          return;
        }

        let inBackground = Services.prefs.getBoolPref(
          "browser.tabs.loadInBackground"
        );
        if (event.shiftKey) {
          inBackground = !inBackground;
        }

        let targetTab = this._getDragTarget(event, { ignoreSides: true });
        let userContextId =
          this._tabbrowserTabs.selectedItem.getAttribute("usercontextid");
        let replace = isTab(targetTab);
        let newIndex = this._getDropIndex(event);
        let urls = links.map(link => link.url);
        let policyContainer =
          Services.droppedLinkHandler.getPolicyContainer(event);
        let triggeringPrincipal =
          Services.droppedLinkHandler.getTriggeringPrincipal(event);

        (async () => {
          if (
            urls.length >=
            Services.prefs.getIntPref("browser.tabs.maxOpenBeforeWarn")
          ) {
            // Sync dialog cannot be used inside drop event handler.
            let answer =
              await gBrowser.OpenInTabsUtils.promiseConfirmOpenInTabs(
                urls.length,
                window
              );
            if (!answer) {
              return;
            }
          }

          // This load could replace the current session history entry in the
          // target tab, which may not have had user interaction before. We
          // consider the drag onto the tab as being user interaction so this
          // entry is still accessible via the back-button.
          let activeEntry =
            targetTab?.linkedBrowser?.browsingContext
              ?.activeSessionHistoryEntry;
          if (activeEntry) {
            activeEntry.hasUserInteraction = true;
          }

          let nextItem = this._tabbrowserTabs.dragAndDropElements[newIndex];
          let tabGroup =
            targetTab?.group ||
            ((isTab(nextItem) || isSplitViewWrapper(nextItem)) &&
              !nextItem.group?.noncontiguous &&
              nextItem.group);
          gBrowser.loadTabs(urls, {
            inBackground,
            replace,
            allowThirdPartyFixup: true,
            targetTab,
            elementIndex: newIndex,
            tabGroup,
            preserveGroupMembership: Boolean(!replace && tabGroup),
            userContextId,
            triggeringPrincipal,
            policyContainer,
          });
        })();
      }

      for (let tab of this._tabbrowserTabs.dragAndDropElements) {
        delete tab.currentIndex;
      }

      if (draggedTab) {
        delete draggedTab._dragData;
      }
    }

    handle_dragend(event) {
      this.#cancelPendingDragOver();
      this.#stopTrackingDragScroll();
      var dt = event.dataTransfer;
      var draggedTab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
      let dragSeen = this.#stopWatchingTabDrag();

      // Prevent this code from running if a tabdrop animation is
      // running since calling finishAnimateTabMove would clear
      // any CSS transition that is running.
      if (draggedTab.hasAttribute("tabdrop-samewindow")) {
        return;
      }

      this.finishMoveTogetherSelectedTabs(draggedTab);
      this.finishAnimateTabMove();
      if (isTabGroupLabel(draggedTab)) {
        this._setIsDraggingTabGroup(draggedTab.group, false);
        this._expandGroupOnDrop(draggedTab);
      }
      this._resetTabsAfterDrop(draggedTab.ownerDocument);

      if (
        dt.mozUserCancelled ||
        dt.dropEffect != "none" ||
        !Services.prefs.getBoolPref("browser.tabs.allowTabDetach") ||
        this._tabbrowserTabs._isCustomizing
      ) {
        delete draggedTab._dragData;
        return;
      }

      // A drag that ends without a drop reports a position the widget code
      // had to work out afterwards. On Wayland that is the last place the
      // pointer had inside the window, also after it went outside, and with
      // fractional scaling it is multiplied by the rounded-up scale. What this
      // window saw of the drag is exact, so that decides where the drag ended.
      let endedInWindow = true;
      let endScreenX = event.screenX;
      let endScreenY = event.screenY;
      if (dragSeen) {
        endedInWindow = !dragSeen.left;
        if (endedInWindow) {
          endScreenX = dragSeen.screenX;
          endScreenY = dragSeen.screenY;
        }
      }

      // Disable detach within the browser toolbox
      let [tabAxisPos, tabAxisStart, tabAxisEnd] = this._tabbrowserTabs
        .verticalMode
        ? [endScreenY, window.screenY, window.screenY + window.outerHeight]
        : [endScreenX, window.screenX, window.screenX + window.outerWidth];

      if (
        endedInWindow &&
        tabAxisPos > tabAxisStart &&
        tabAxisPos < tabAxisEnd
      ) {
        // also avoid detaching if the tab was dropped too close to
        // the tabbar (half a tab)
        let rect = window.windowUtils.getBoundsWithoutFlushing(
          this._tabbrowserTabs.arrowScrollbox
        );
        let crossAxisPos = this._tabbrowserTabs.verticalMode
          ? endScreenX
          : endScreenY;
        let crossAxisStart, crossAxisEnd;
        if (this._tabbrowserTabs.verticalMode) {
          if (
            (RTL_UI && this._tabbrowserTabs._sidebarPositionStart) ||
            (!RTL_UI && !this._tabbrowserTabs._sidebarPositionStart)
          ) {
            crossAxisStart =
              window.mozInnerScreenX + rect.right - 1.5 * rect.width;
            crossAxisEnd = window.screenX + window.outerWidth;
          } else {
            crossAxisStart = window.screenX;
            crossAxisEnd =
              window.mozInnerScreenX + rect.left + 1.5 * rect.width;
          }
        } else {
          crossAxisStart = window.screenY;
          crossAxisEnd = window.mozInnerScreenY + rect.top + 1.5 * rect.height;
        }
        if (crossAxisPos > crossAxisStart && crossAxisPos < crossAxisEnd) {
          return;
        }
      }

      // screen.availLeft et. al. only check the screen that this window is on,
      // but we want to look at the screen the tab is being dropped onto.
      var screen = event.screen;
      var availX = {},
        availY = {},
        availWidth = {},
        availHeight = {};
      // Get available rect in desktop pixels.
      screen.GetAvailRectDisplayPix(availX, availY, availWidth, availHeight);
      availX = availX.value;
      availY = availY.value;
      availWidth = availWidth.value;
      availHeight = availHeight.value;

      // Compute the final window size in desktop pixels ensuring that the new
      // window entirely fits within `screen`.
      let ourCssToDesktopScale =
        window.devicePixelRatio / window.desktopToDeviceScale;
      let screenCssToDesktopScale =
        screen.defaultCSSScaleFactor / screen.contentsScaleFactor;

      // NOTE(emilio): Multiplying the sizes here for screenCssToDesktopScale
      // means that we'll try to create a window that has the same amount of CSS
      // pixels than our current window, not the same amount of device pixels.
      // There are pros and cons of both conversions, though this matches the
      // pre-existing intended behavior.
      var winWidth = Math.min(
        window.outerWidth * screenCssToDesktopScale,
        availWidth
      );
      var winHeight = Math.min(
        window.outerHeight * screenCssToDesktopScale,
        availHeight
      );

      // This is slightly tricky: _dragData.offsetX/Y is an offset in CSS
      // pixels. Since we're doing the sizing above based on those, we also need
      // to apply the offset with pixels relative to the screen's scale rather
      // than our scale.
      var left = Math.min(
        Math.max(
          endScreenX * ourCssToDesktopScale -
            draggedTab._dragData.offsetX * screenCssToDesktopScale,
          availX
        ),
        availX + availWidth - winWidth
      );
      var top = Math.min(
        Math.max(
          endScreenY * ourCssToDesktopScale -
            draggedTab._dragData.offsetY * screenCssToDesktopScale,
          availY
        ),
        availY + availHeight - winHeight
      );

      // Convert back left and top to our CSS pixel space.
      left /= ourCssToDesktopScale;
      top /= ourCssToDesktopScale;

      delete draggedTab._dragData;

      if (gBrowser.tabs.length == 1) {
        // resize _before_ move to ensure the window fits the new screen.  if
        // the window is too large for its screen, the window manager may do
        // automatic repositioning.
        //
        // Since we're resizing before moving to our new screen, we need to use
        // sizes relative to the current screen. If we moved, then resized, then
        // we could avoid this special-case and share this with the else branch
        // below...
        winWidth /= ourCssToDesktopScale;
        winHeight /= ourCssToDesktopScale;

        window.resizeTo(winWidth, winHeight);
        window.moveTo(left, top);
        window.focus();
      } else {
        // We're opening a new window in a new screen, so make sure to use sizes
        // relative to the new screen.
        winWidth /= screenCssToDesktopScale;
        winHeight /= screenCssToDesktopScale;

        let props = { screenX: left, screenY: top, suppressanimation: 1 };
        gBrowser.replaceTabsWithWindow(draggedTab, props);
      }
      event.stopPropagation();
    }

    handle_dragleave(event) {
      this.#dragTime = 0;

      // This does not work at all (see bug 458613)
      var target = event.relatedTarget;
      while (target && target != this._tabbrowserTabs) {
        target = target.parentNode;
      }
      if (target) {
        return;
      }

      this.#cancelPendingDragOver();
      this._tabDropIndicator.hidden = true;
      event.stopPropagation();
    }

    // Utilities

    get _rtlMode() {
      return !this._tabbrowserTabs.verticalMode && RTL_UI;
    }

    /**
     * Follows a tab drag for as long as it lasts, so that the end of a drag
     * no target accepted can be placed without the position dragend reports.
     *
     * @param {DragEvent} event The event that starts the drag.
     */
    #watchTabDrag(event) {
      this.#stopWatchingTabDrag();
      let seen = {
        screenX: event.screenX,
        screenY: event.screenY,
        left: false,
        handleEvent(e) {
          if (e.type == "dragleave") {
            // Moving between two elements of this window is a leave as well,
            // but the dragover that follows it takes the mark back.
            this.left = true;
          } else {
            this.screenX = e.screenX;
            this.screenY = e.screenY;
            this.left = false;
          }
        },
      };
      for (let type of ["dragenter", "dragover", "dragleave"]) {
        window.addEventListener(type, seen, true);
      }
      this.#tabDragSeen = seen;
    }

    #stopWatchingTabDrag() {
      let seen = this.#tabDragSeen;
      this.#tabDragSeen = null;
      if (seen) {
        for (let type of ["dragenter", "dragover", "dragleave"]) {
          window.removeEventListener(type, seen, true);
        }
      }
      return seen;
    }

    #snapshotDragEvent(event, draggedTab) {
      return {
        dataTransfer: event.dataTransfer,
        target: event.target,
        originalTarget: event.originalTarget,
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        isTrusted: event.isTrusted,
        _draggedTab: draggedTab,
      };
    }

    #scheduleDragOverFrame() {
      if (
        this.#dragOverRafId !== null ||
        typeof window.requestAnimationFrame !== "function"
      ) {
        return;
      }
      this.#dragOverRafId = window.requestAnimationFrame(() => {
        this.#dragOverRafId = null;
        const pending = this.#pendingDragOver;
        if (!pending) {
          return;
        }
        this.#pendingDragOver = null;
        if (!pending._draggedTab?._dragData || !this.#isMovingTab()) {
          return;
        }
        this._animateTabMove(pending);
        window.TreeTabsDnD?.updateDragOver?.(this._tabbrowserTabs, pending);
        this.#scheduleDragOverFrame();
      });
    }

    #flushPendingDragOver() {
      if (this.#dragOverRafId !== null) {
        window.cancelAnimationFrame?.(this.#dragOverRafId);
        this.#dragOverRafId = null;
      }
      const pending = this.#pendingDragOver;
      this.#pendingDragOver = null;
      if (pending && pending._draggedTab?._dragData && this.#isMovingTab()) {
        this._animateTabMove(pending);
        window.TreeTabsDnD?.updateDragOver?.(this._tabbrowserTabs, pending);
      }
    }

    #cancelPendingDragOver() {
      if (this.#dragOverRafId !== null) {
        window.cancelAnimationFrame?.(this.#dragOverRafId);
        this.#dragOverRafId = null;
      }
      this.#pendingDragOver = null;
    }

    #startTrackingDragScroll(scrollContainer, dragData) {
      this.#stopTrackingDragScroll();
      const scrollEl = scrollContainer?.scrollbox || scrollContainer;
      if (!scrollEl || typeof scrollEl.addEventListener !== "function") {
        return;
      }
      const onScroll = () => {
        if (dragData) {
          dragData.currentScrollPos = scrollContainer.scrollPosition;
        }
        this.#dragScrollDirty = false;
      };
      scrollEl.addEventListener("scroll", onScroll, { passive: true });
      this.#dragScrollCleanup = () => {
        scrollEl.removeEventListener("scroll", onScroll);
      };
    }

    #stopTrackingDragScroll() {
      if (this.#dragScrollCleanup) {
        this.#dragScrollCleanup();
        this.#dragScrollCleanup = null;
      }
      this.#dragScrollDirty = false;
    }

    #setMovingTabMode(movingTab) {
      const want = Boolean(movingTab);
      if (this._tabbrowserTabs.hasAttribute("movingtab") !== want) {
        this._tabbrowserTabs.toggleAttribute("movingtab", want);
      }
      const navBar = document.getElementById("nav-bar");
      if (this._tabbrowserTabs.verticalMode) {
        if (navBar && navBar.hasAttribute("movingtab") !== want) {
          navBar.toggleAttribute("movingtab", want);
        }
        if (!want && gNavToolbox?.hasAttribute("movingtab")) {
          gNavToolbox.removeAttribute("movingtab");
        }
      } else {
        if (gNavToolbox && gNavToolbox.hasAttribute("movingtab") !== want) {
          gNavToolbox.toggleAttribute("movingtab", want);
        }
        if (!want && navBar?.hasAttribute("movingtab")) {
          navBar.removeAttribute("movingtab");
        }
      }
    }

    _getDropIndex(event) {
      let item = this._getDragTarget(event);
      if (!item) {
        return this._tabbrowserTabs.dragAndDropElements.length;
      }
      if (item.splitview) {
        item = item.splitview;
      }
      let isBeforeMiddle;

      let elementForSize = elementToMove(item);
      let cachedRect =
        this._tabbrowserTabs.verticalMode &&
        window.windowUtils?.getBoundsWithoutFlushing?.(elementForSize);
      let rect =
        cachedRect && (cachedRect.height > 0 || cachedRect.width > 0)
          ? cachedRect
          : elementForSize.getBoundingClientRect();
      if (this._tabbrowserTabs.verticalMode) {
        let middle = rect.top + rect.height / 2;
        isBeforeMiddle = event.clientY < middle;
      } else {
        let middle = rect.left + rect.width / 2;
        isBeforeMiddle = this._rtlMode
          ? event.clientX > middle
          : event.clientX < middle;
      }
      return item.elementIndex + (isBeforeMiddle ? 0 : 1);
    }

    /**
     * Returns the tab, tab group label or split view wrapper where an event happened,
     * it didn't occur on a tab or tab group label.
     *
     * @param {Event} event
     *   The event for which we want to know on which element it happened.
     * @param {object} options
     * @param {boolean} options.ignoreSides
     *   If set to true: events will only be associated with an element if they
     *   happened on its central part (from 25% to 75%); if they happened on the
     *   left or right sides of the tab, the method will return null.
     * @param {boolean} options.findClosestTarget
     *   When the event resolves to the scrollbox itself (landed in the margins
     *   around an item rather than on one), associate it with the tab, tab group
     *   label, or split view wrapper horizontally overlapping the event's
     *   coordinates.
     */
    _getDragTarget(
      event,
      { ignoreSides = false, findClosestTarget = true } = {}
    ) {
      let { target } = event;
      if (
        findClosestTarget &&
        target === this._tabbrowserTabs.arrowScrollbox &&
        !this._tabbrowserTabs.verticalMode
      ) {
        return this.#getHorizontalScrollboxDragTarget(event, ignoreSides);
      }
      while (target) {
        if (
          isTab(target) ||
          isTabGroupLabel(target) ||
          isSplitViewWrapper(target)
        ) {
          break;
        }
        if (
          findClosestTarget &&
          (target.classList?.contains("tab-group-label-container") ||
            target.classList?.contains("tab-group-label-hover-highlight"))
        ) {
          const groupLabel = target.closest?.("tab-group")?.labelElement;
          if (groupLabel) {
            target = groupLabel;
            break;
          }
        }
        target = target.parentNode;
      }
      if (target && ignoreSides) {
        let measureTarget = isTabGroupLabel(target)
          ? elementToMove(target)
          : target;
        let cachedRect =
          this._tabbrowserTabs.verticalMode &&
          window.windowUtils?.getBoundsWithoutFlushing?.(measureTarget);
        let rect =
          cachedRect && (cachedRect.height > 0 || cachedRect.width > 0)
            ? cachedRect
            : measureTarget.getBoundingClientRect();
        if (this._tabbrowserTabs.verticalMode) {
          if (isTabGroupLabel(target)) {
            const grp = target.group;
            let yMin = rect.top + rect.height * 0.2;
            let yMax =
              !grp?.collapsed || grp?.hasActiveTab
                ? rect.bottom
                : rect.bottom - rect.height * 0.2;
            if (event.clientY < yMin || event.clientY > yMax) {
              return null;
            }
          } else {
            let yMin = rect.top + rect.height * 0.25;
            let yMax = rect.bottom - rect.height * 0.25;
            if (event.clientY < yMin || event.clientY > yMax) {
              return null;
            }
          }
        } else {
          let xMin = rect.left + rect.width * 0.25;
          let xMax = rect.right - rect.width * 0.25;
          if (isTab(target) && target.splitview) {
            let [lTab, rTab] = window.RTL_UI
              ? [...target.splitview.tabs].reverse()
              : target.splitview.tabs;
            let lRect = lTab.getBoundingClientRect();
            let rRect = rTab.getBoundingClientRect();
            xMin = lRect.left + lRect.width * 0.25;
            xMax = rRect.right - rRect.width * 0.25;
          }
          if (event.clientX < xMin || event.clientX > xMax) {
            return null;
          }
        }
      }
      return target;
    }

    /**
     * Locates the drag target that horizontally overlaps with the event
     * coordinates.
     *
     * @param {Event} event
     *   The event for which we want to know on which element it happened.
     * @param {boolean} ignoreSides
     *   If set to true: events will only be associated with an element if they
     *   happened on its central part (from 25% to 75%).
     * @returns {Element}
     *   The element that matches the horizontal bounds of the event, or
     *   `undefined` if no matching element is found.
     */
    #getHorizontalScrollboxDragTarget(event, ignoreSides) {
      function isWithinBounds(el) {
        let { width } = window.windowUtils.getBoundsWithoutFlushing(el);
        const offset = ignoreSides ? width * 0.25 : 0;
        const startX = el.screenX + offset;
        const endX = el.screenX + width - offset;
        return startX <= event.screenX && event.screenX <= endX;
      }
      return this._tabbrowserTabs.dragAndDropElements.find(isWithinBounds);
    }

    #isMovingTab() {
      return this._tabbrowserTabs.hasAttribute("movingtab");
    }

    // Tab groups

    /**
     * When a tab group is being dragged, it fully collapses, even if it
     * contains the active tab. Since all of its tabs will become invisible,
     * the cache of visible tabs needs to be updated. Similarly, when the user
     * stops dragging the tab group, it needs to return to normal, which may
     * result in grouped tabs becoming visible again.
     *
     * @param {MozTabbrowserTabGroup} tabGroup
     * @param {boolean} isDragging
     */
    _setIsDraggingTabGroup(tabGroup, isDragging) {
      tabGroup.isBeingDragged = isDragging;
      this._tabbrowserTabs._invalidateCachedVisibleTabs();
    }

    _expandGroupOnDrop(draggedTab) {
      if (
        isTabGroupLabel(draggedTab) &&
        draggedTab._dragData?.expandGroupOnDrop
      ) {
        draggedTab.group.collapsed = false;
      }
    }

    /**
     * @param {MozTabbrowserTab|typeof MozTabbrowserTabGroup.labelElement} dropElement
     */
    _triggerDragOverGrouping(dropElement) {
      this._clearDragOverGroupingTimer();

      if (!this._tabbrowserTabs.hasAttribute("movingtab-group")) {
        this._tabbrowserTabs.toggleAttribute("movingtab-group", true);
      }
      if (this._tabbrowserTabs.hasAttribute("movingtab-ungroup")) {
        this._tabbrowserTabs.removeAttribute("movingtab-ungroup");
      }
      if (this.#activeGroupTarget && this.#activeGroupTarget != dropElement) {
        this.#activeGroupTarget.removeAttribute("dragover-groupTarget");
      }
      this.#activeGroupTarget = dropElement;
      if (!dropElement.hasAttribute("dragover-groupTarget")) {
        dropElement.toggleAttribute("dragover-groupTarget", true);
      }
    }

    _clearDragOverGroupingTimer() {
      if (this._dragOverGroupingTimer) {
        clearTimeout(this._dragOverGroupingTimer);
        this._dragOverGroupingTimer = 0;
      }
    }

    _setDragOverGroupColor(groupColorCode) {
      const normalized = groupColorCode || null;
      if (this.#lastDragOverGroupColor === normalized) {
        return;
      }
      this.#lastDragOverGroupColor = normalized;
      if (!normalized) {
        this._tabbrowserTabs.style.removeProperty("--dragover-tab-group-color");
        this._tabbrowserTabs.style.removeProperty(
          "--dragover-tab-group-color-invert"
        );
        this._tabbrowserTabs.style.removeProperty(
          "--dragover-tab-group-color-pale"
        );
        return;
      }
      const isNovaEnabled = Services.prefs.getBoolPref(
        "browser.nova.enabled",
        false
      );

      this._tabbrowserTabs.style.setProperty(
        "--dragover-tab-group-color",
        isNovaEnabled
          ? `var(--tab-group-${normalized})`
          : `var(--tab-group-color-${normalized})`
      );
      this._tabbrowserTabs.style.setProperty(
        "--dragover-tab-group-color-invert",
        isNovaEnabled
          ? `var(--tab-group-${normalized}-invert`
          : `var(--tab-group-color-${normalized}-invert)`
      );
      this._tabbrowserTabs.style.setProperty(
        "--dragover-tab-group-color-pale",
        `var(--tab-group-color-${normalized}-pale)`
      );
    }

    /**
     * @param {MozTabbrowserTab|typeof MozTabbrowserTabGroup.labelElement} [element]
     */
    _resetGroupTarget(element = this.#activeGroupTarget) {
      element?.removeAttribute("dragover-groupTarget");
      if (!element || element === this.#activeGroupTarget) {
        this.#activeGroupTarget = null;
      }
    }

    #setGroupColorAttributes(colorCode) {
      this._setDragOverGroupColor(colorCode);
      const wantAdd = Boolean(colorCode);
      if (this._tabbrowserTabs.hasAttribute("movingtab-addToGroup") !== wantAdd) {
        this._tabbrowserTabs.toggleAttribute("movingtab-addToGroup", wantAdd);
      }
      const wantUngroup = !colorCode;
      if (this._tabbrowserTabs.hasAttribute("movingtab-ungroup") !== wantUngroup) {
        this._tabbrowserTabs.toggleAttribute("movingtab-ungroup", wantUngroup);
      }
    }

    // Drag start

    startTabDrag(event, tab, { fromTabList = false } = {}) {
      if (this.expandOnHover) {
        // Temporarily disable MousePosTracker while dragging
        MousePosTracker.removeListener(document.defaultView.SidebarController);
      }
      if (this._tabbrowserTabs.isContainerVerticalPinnedGrid(tab)) {
        // In expanded vertical mode, the max number of pinned tabs per row is dynamic
        // Set this before adjusting dragged tab's position
        let pinnedTabs = this._tabbrowserTabs.visibleTabs.slice(
          0,
          gBrowser.pinnedTabCount
        );
        let tabsPerRow = 0;
        let position = RTL_UI
          ? window.windowUtils.getBoundsWithoutFlushing(
              this._tabbrowserTabs.pinnedTabsContainer
            ).right
          : 0;
        for (let pinnedTab of pinnedTabs) {
          let tabPosition;
          let rect = window.windowUtils.getBoundsWithoutFlushing(pinnedTab);
          if (RTL_UI) {
            tabPosition = rect.right;
            if (tabPosition > position) {
              break;
            }
          } else {
            tabPosition = rect.left;
            if (tabPosition < position) {
              break;
            }
          }
          tabsPerRow++;
          position = tabPosition;
        }
        this._maxTabsPerRow = tabsPerRow;
      }

      if (tab.multiselected) {
        for (let multiselectedTab of gBrowser.selectedTabs.filter(
          t => t.pinned != tab.pinned
        )) {
          gBrowser.removeFromMultiSelectedTabs(multiselectedTab);
        }
      }

      let dataTransferOrderedTabs;
      if (fromTabList || isTabGroupLabel(tab)) {
        // Dragging a group label or an item in the all tabs menu doesn't
        // change the currently selected tabs, and it's not possible to select
        // multiple tabs from the list, thus handle only the dragged tab in
        // this case.
        dataTransferOrderedTabs = [tab];
      } else {
        this._tabbrowserTabs.selectedItem = tab;
        let selectedElements = gBrowser.selectedElements;
        let otherSelectedElements = selectedElements.filter(
          selectedEle => selectedEle != tab
        );
        dataTransferOrderedTabs = [tab].concat(otherSelectedElements);
      }

      let dt = event.dataTransfer;
      for (let i = 0; i < dataTransferOrderedTabs.length; i++) {
        let dtTab = dataTransferOrderedTabs[i];
        dt.mozSetDataAt(TAB_DROP_TYPE, dtTab, i);
        if (isTab(dtTab)) {
          let dtBrowser =
            gBrowser.getTabContentBrowser?.(dtTab) || dtTab.linkedBrowser;

          // We must not set text/x-moz-url or text/plain data here,
          // otherwise trying to detach the tab by dropping it on the desktop
          // may result in an "internet shortcut"
          dt.mozSetDataAt(
            "text/x-moz-text-internal",
            dtBrowser.currentURI.spec,
            i
          );
        }
      }

      // Set the cursor to an arrow during tab drags.
      dt.mozCursor = "default";

      // Set the tab as the source of the drag, which ensures we have a stable
      // node to deliver the `dragend` event.  See bug 1345473.
      dt.addElement(tab);

      let clientPos = ele => {
        const cached = window.windowUtils?.getBoundsWithoutFlushing?.(ele);
        const rect =
          cached && (cached.height > 0 || cached.width > 0)
            ? cached
            : ele.getBoundingClientRect();
        return this._tabbrowserTabs.verticalMode ? rect.top : rect.left;
      };
      let tabOffset = clientPos(tab) - clientPos(this._tabbrowserTabs);
      let initialScrollContainer =
        this._tabbrowserTabs.verticalMode && tab.pinned
          ? this._tabbrowserTabs.pinnedTabsContainer
          : this._tabbrowserTabs.arrowScrollbox;
      let initialScrollPos = initialScrollContainer.scrollPosition;

      // Create a canvas to which we capture the current tab.
      // Until canvas is HiDPI-aware (bug 780362), we need to scale the desired
      // canvas size (in CSS pixels) to the window's backing resolution in order
      // to get a full-resolution drag image for use on HiDPI displays.
      let scale = window.devicePixelRatio;
      let canvas = this._tabbrowserTabs._dndCanvas;
      if (!canvas) {
        this._tabbrowserTabs._dndCanvas = canvas = document.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "canvas"
        );
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.mozOpaque = true;
      }

      let cssDragWidth = 160;
      let cssDragHeight = 90;
      const setCanvasSize = (w, h) => {
        if (canvas.width !== w) {
          canvas.width = w;
        }
        if (canvas.height !== h) {
          canvas.height = h;
        }
      };
      let toDrag = canvas;
      let dragImageOffset = -16;
      let splitViewTab;
      if (isSplitViewWrapper(tab)) {
        splitViewTab = tab.tabs.find(t => t.selected);
      }
      let thumbTab = splitViewTab || (isTab(tab) ? tab : null);
      let browser = thumbTab
        ? gBrowser.getTabContentBrowser?.(thumbTab) || thumbTab.linkedBrowser
        : false;
      const ensureLinuxDragPanel = (widthPx, heightPx) => {
        if (!this._tabbrowserTabs._dndPanel) {
          this._tabbrowserTabs._dndCanvas = canvas;
          this._tabbrowserTabs._dndPanel = document.createXULElement("panel");
          this._tabbrowserTabs._dndPanel.className = "dragfeedback-tab";
          this._tabbrowserTabs._dndPanel.setAttribute("type", "drag");
          let wrapper = document.createElementNS(
            "http://www.w3.org/1999/xhtml",
            "div"
          );
          wrapper.appendChild(canvas);
          this._tabbrowserTabs._dndPanel.appendChild(wrapper);
          this._tabbrowserTabs._dndPanelWrapper = wrapper;
          document.documentElement.appendChild(this._tabbrowserTabs._dndPanel);
        }
        const wrapper =
          this._tabbrowserTabs._dndPanelWrapper ||
          this._tabbrowserTabs._dndPanel.firstElementChild;
        if (wrapper) {
          const nextWidth = `${widthPx}px`;
          const nextHeight = `${heightPx}px`;
          if (wrapper.style.width !== nextWidth) {
            wrapper.style.width = nextWidth;
          }
          if (wrapper.style.height !== nextHeight) {
            wrapper.style.height = nextHeight;
          }
        }
        return this._tabbrowserTabs._dndPanel;
      };
      const isPendingThumbTab = Boolean(
        thumbTab &&
          (thumbTab.hasAttribute?.("pending") ||
            !thumbTab.linkedPanel ||
            !browser)
      );
      if (isTabGroupLabel(tab)) {
        const labelBounds = window.windowUtils.getBoundsWithoutFlushing(tab);
        const groupText =
          tab.group?.label?.trim() ||
          tab.value?.trim() ||
          tab.textContent?.trim() ||
          "Group";
        const tabCount = tab.group?.allDescendantTabs?.length ?? tab.group?.tabs?.length ?? 0;
        const badgeText = tabCount > 0 ? ` (${tabCount})` : "";
        cssDragWidth = Math.min(
          260,
          Math.max(64, Math.ceil((labelBounds.width || 96) + 24))
        );
        cssDragHeight = Math.max(28, Math.ceil((labelBounds.height || 22) + 6));
        setCanvasSize(
          Math.round(cssDragWidth * scale),
          Math.round(cssDragHeight * scale)
        );
        const ctx = canvas.getContext("2d");
        const cs = window.getComputedStyle(tab);
        const bg =
          cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)"
            ? cs.backgroundColor
            : "#3b82f6";
        const fg = cs.color || "#ffffff";
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.scale(scale, scale);
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(1, 1, cssDragWidth - 2, cssDragHeight - 2, 6);
        } else {
          ctx.rect(1, 1, cssDragWidth - 2, cssDragHeight - 2);
        }
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.font = `${cs.fontWeight || "600"} ${cs.fontSize || "12px"} ${cs.fontFamily || "sans-serif"}`;
        ctx.textBaseline = "middle";
        ctx.fillText(`${groupText}${badgeText}`, 10, cssDragHeight / 2, cssDragWidth - 20);
        ctx.restore();
        const platform = AppConstants.platform;
        toDrag =
          platform == "win" || platform == "macosx"
            ? canvas
            : ensureLinuxDragPanel(cssDragWidth, cssDragHeight);
        dragImageOffset = -8;
      } else if (isPendingThumbTab) {
        cssDragWidth = 180;
        cssDragHeight = 32;
        setCanvasSize(
          Math.round(cssDragWidth * scale),
          Math.round(cssDragHeight * scale)
        );
        const ctx = canvas.getContext("2d");
        const title = thumbTab.label?.trim() || "Tab";
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.scale(scale, scale);
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(1, 1, cssDragWidth - 2, cssDragHeight - 2, 6);
        } else {
          ctx.rect(1, 1, cssDragWidth - 2, cssDragHeight - 2);
        }
        ctx.fillStyle = "#2b2a33";
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
        ctx.stroke();
        ctx.fillStyle = "#fbfbfe";
        ctx.font = "500 12px sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText(title, 10, cssDragHeight / 2, cssDragWidth - 20);
        ctx.restore();
        const platform = AppConstants.platform;
        toDrag =
          platform == "win" || platform == "macosx"
            ? canvas
            : ensureLinuxDragPanel(cssDragWidth, cssDragHeight);
        dragImageOffset = -8;
      } else if (gMultiProcessBrowser) {
        setCanvasSize(
          Math.round(cssDragWidth * scale),
          Math.round(cssDragHeight * scale)
        );
        var context = canvas.getContext("2d");
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);

        let captureListener;
        let platform = AppConstants.platform;
        // On Windows and Mac we can update the drag image during a drag
        // using updateDragImage. On Linux, we can use a panel.
        if (platform == "win" || platform == "macosx") {
          captureListener = function () {
            dt.updateDragImage(canvas, dragImageOffset, dragImageOffset);
          };
        } else {
          toDrag = ensureLinuxDragPanel(cssDragWidth, cssDragHeight);
        }
        // PageThumb is async with e10s but that's fine
        // since we can update the image during the dnd.
        PageThumbs.captureToCanvas(browser, canvas)
          .then(captureListener)
          .catch(e => console.error(e));
      } else {
        // For the non e10s case we can just use PageThumbs
        // sync, so let's use the canvas for setDragImage.
        setCanvasSize(
          Math.round(cssDragWidth * scale),
          Math.round(cssDragHeight * scale)
        );
        PageThumbs.captureToCanvas(browser, canvas).catch(e =>
          console.error(e)
        );
        dragImageOffset = dragImageOffset * scale;
      }
      dt.setDragImage(toDrag, dragImageOffset, dragImageOffset);

      let movingTabs = tab.multiselected ? gBrowser.selectedElements : [tab];
      let movingTabsSet = new Set(movingTabs);

      let dropEffect = this.getDropEffectForTabDrag(event);
      let isMovingInTabStrip = !fromTabList && dropEffect == "move";
      let collapseTabGroupDuringDrag =
        isMovingInTabStrip && isTabGroupLabel(tab) && !tab.group.collapsed;

      tab._dragData = {
        offsetX: this._tabbrowserTabs.verticalMode
          ? event.screenX - window.screenX
          : event.screenX - window.screenX - tabOffset,
        offsetY: this._tabbrowserTabs.verticalMode
          ? event.screenY - window.screenY - tabOffset
          : event.screenY - window.screenY,
        scrollPos: initialScrollPos,
        currentScrollPos: initialScrollPos,
        screenX: event.screenX,
        screenY: event.screenY,
        clientX: event.clientX,
        clientY: event.clientY,
        movingTabs,
        movingTabsSet,
        fromTabList,
        tabGroupCreationColor: gBrowser.tabGroupMenu.nextUnusedColor,
        expandGroupOnDrop: collapseTabGroupDuringDrag,
      };
      if (isMovingInTabStrip) {
        this.#startTrackingDragScroll(initialScrollContainer, tab._dragData);
      }
      if (this._rtlMode) {
        // Reverse order to handle positioning in `_updateTabStylesOnDrag`
        // and animation in `_animateTabMove`
        tab._dragData.movingTabs.reverse();
      }

      window.TreeTabsDnD?.onDragStart?.(this._tabbrowserTabs, event, tab);

      this.#watchTabDrag(event);

      if (isMovingInTabStrip) {
        this.#setMovingTabMode(true);

        if (tab.multiselected) {
          this._moveTogetherSelectedTabs(tab);
        } else if (isTabGroupLabel(tab)) {
          this._setIsDraggingTabGroup(tab.group, true);
        }
      }

      event.stopPropagation();

      if (fromTabList) {
        Glean.browserUiInteraction.allTabsPanelDragstartTabEventCount.add(1);
      }
    }

    /* In order to to drag tabs between both the pinned arrowscrollbox (pinned tab container)
      and unpinned arrowscrollbox (tabbrowser-arrowscrollbox), the dragged tabs need to be
      positioned absolutely. This results in a shift in the layout, filling the empty space.
      This function updates the position and widths of elements affected by this layout shift
      when the tab is first selected to be dragged.
    */
    _updateTabStylesOnDrag(tab, dropEffect) {
      let tabStripItemElement = elementToMove(tab);
      const nextPointerEvents = dropEffect == "copy" ? "auto" : "";
      if (tabStripItemElement.hasAttribute("dragtarget")) {
        if (tabStripItemElement.style.pointerEvents !== nextPointerEvents) {
          tabStripItemElement.style.pointerEvents = nextPointerEvents;
        }
        return;
      }

      let isVertical = this._tabbrowserTabs.verticalMode;
      let isPinned = tab.pinned;
      let dragAndDropElements = this._tabbrowserTabs.dragAndDropElements;
      let isGrid = this._tabbrowserTabs.isContainerVerticalPinnedGrid(tab);
      let periphery = document.getElementById(
        "tabbrowser-arrowscrollbox-periphery"
      );
      let { movingTabs, movingTabsSet, expandGroupOnDrop } = tab._dragData;

      // Read all layout and containing-block metrics before any style mutations
      // to prevent synchronous reflows and compute the exact offsetParent Y-origin.
      let pinnedRect = window.windowUtils.getBoundsWithoutFlushing(
        this._tabbrowserTabs.pinnedTabsContainer.scrollbox
      );
      let pinnedContainerRect = window.windowUtils.getBoundsWithoutFlushing(
        this._tabbrowserTabs.pinnedTabsContainer
      );
      let unpinnedRect = window.windowUtils.getBoundsWithoutFlushing(
        this._tabbrowserTabs.arrowScrollbox.scrollbox
      );
      let tabContainerRect = window.windowUtils.getBoundsWithoutFlushing(
        this._tabbrowserTabs
      );
      let rect =
        window.windowUtils.getBoundsWithoutFlushing(tabStripItemElement);
      let offsetParent = tabStripItemElement.offsetParent;
      let offsetParentRect = offsetParent
        ? window.windowUtils.getBoundsWithoutFlushing(offsetParent)
        : null;
      let offsetParentStyle = offsetParent
        ? window.getComputedStyle(offsetParent)
        : null;
      let movingTabsOffsetX = offsetParentRect
        ? offsetParentRect.x +
          (parseFloat(offsetParentStyle?.borderLeftWidth) || 0)
        : 0;
      let movingTabsOffsetY = offsetParentRect
        ? offsetParentRect.top +
          (parseFloat(offsetParentStyle?.borderTopWidth) || 0)
        : isGrid
          ? pinnedRect.top
          : tabContainerRect.top;

      let draggedStyle = window.getComputedStyle(tabStripItemElement);
      let draggedMarginTop = parseFloat(draggedStyle?.marginTop) || 0;
      let draggedMarginBottom = parseFloat(draggedStyle?.marginBottom) || 0;
      let draggedPitch = Math.max(
        0,
        rect.height + draggedMarginTop + draggedMarginBottom
      );
      tab._dragData.initialDraggedRect = {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        pitch: draggedPitch,
      };

      const movingMarginTops = new Map();
      for (let movingItem of movingTabs) {
        let el = elementToMove(movingItem);
        if (!movingMarginTops.has(el)) {
          let cs =
            el === tabStripItemElement
              ? draggedStyle
              : window.getComputedStyle(el);
          movingMarginTops.set(el, parseFloat(cs?.marginTop) || 0);
        }
      }

      let verticalPlaceholderEl = null;
      let verticalPlaceholderMarginTop = 0;
      if (isVertical && !isGrid) {
        let numPinned = gBrowser.pinnedTabCount;
        let containerEnd = isPinned ? numPinned : dragAndDropElements.length;
        let lastMovingIdx = -1;
        for (let movingItem of movingTabs) {
          let idx = movingItem.elementIndex;
          if (typeof idx == "number" && idx > lastMovingIdx) {
            lastMovingIdx = idx;
          }
        }
        if (lastMovingIdx < 0) {
          lastMovingIdx = dragAndDropElements.indexOf(tab);
        }
        for (let i = lastMovingIdx + 1; i < containerEnd; i++) {
          let raw = dragAndDropElements[i];
          if (!raw || raw.pinned != isPinned) {
            continue;
          }
          let moveEl = elementToMove(raw);
          if (
            movingTabsSet.has(raw) ||
            movingTabsSet.has(moveEl) ||
            (expandGroupOnDrop && raw.group == tab.group)
          ) {
            continue;
          }
          verticalPlaceholderEl =
            isTabGroupLabel(raw) && raw.group ? raw.group : moveEl;
          verticalPlaceholderMarginTop =
            parseFloat(
              window.getComputedStyle(verticalPlaceholderEl)?.marginTop
            ) || 0;
          break;
        }
      }

      const tabsOrigBounds = new Map();
      /** @type {(MozTabbrowserTab|typeof MozTabbrowserTabGroup.labelElement)[]} */
      let suppressTransitionsFor = [];
      if (!isVertical || isGrid) {
        for (let rawItem of dragAndDropElements) {
          let t = elementToMove(rawItem);
          tabsOrigBounds.set(t, window.windowUtils.getBoundsWithoutFlushing(t));
        }
      }

      if (tabStripItemElement.style.pointerEvents !== nextPointerEvents) {
        tabStripItemElement.style.pointerEvents = nextPointerEvents;
      }

      if (isPinned && isVertical) {
        this._tabbrowserTabs.pinnedTabsContainer.setAttribute("dragActive", "");
      }

      if (this._tabbrowserTabs.pinnedTabsContainer.firstChild) {
        this._tabbrowserTabs.pinnedTabsContainer.scrollbox.style.height =
          pinnedRect.height + "px";
        // Use "minHeight" so as not to interfere with user preferences for height.
        this._tabbrowserTabs.pinnedTabsContainer.style.minHeight =
          pinnedContainerRect.height + "px";
        this._tabbrowserTabs.pinnedTabsContainer.scrollbox.style.width =
          pinnedRect.width + "px";
      }
      this._tabbrowserTabs.arrowScrollbox.scrollbox.style.height =
        unpinnedRect.height + "px";
      this._tabbrowserTabs.arrowScrollbox.scrollbox.style.width =
        unpinnedRect.width + "px";

      this.#styledDragDocument = document;
      this.#styledDragElements.clear();
      this.#styledDragElements.add(tabStripItemElement);

      if (!isVertical) {
        for (let rawItem of dragAndDropElements) {
          let t = elementToMove(rawItem);
          this.#styledDragElements.add(t);
          let tabRect = tabsOrigBounds.get(t);

          // Prevent flex rules from resizing non dragged tabs while the dragged
          // tabs are positioned absolutely
          t.style.maxWidth = tabRect.width + "px";
          // Prevent non-moving tab strip items from performing any animations
          // at the very beginning of the drag operation; this prevents them
          // from appearing to move while the dragged tabs are positioned absolutely
          let isTabInCollapsingGroup =
            expandGroupOnDrop && rawItem.group == tab.group;
          if (
            !movingTabsSet.has(rawItem) &&
            !movingTabsSet.has(t) &&
            !isTabInCollapsingGroup
          ) {
            t.style.transition = "none";
            suppressTransitionsFor.push(t);
          }
        }
      } else if (isGrid) {
        for (let rawItem of dragAndDropElements) {
          if (rawItem.pinned) {
            this.#styledDragElements.add(elementToMove(rawItem));
          }
        }
      }

      for (let movingTab of movingTabs) {
        this.#styledDragElements.add(elementToMove(movingTab));
      }

      if (suppressTransitionsFor.length) {
        window
          .promiseDocumentFlushed(() => {})
          .then(() => {
            window.requestAnimationFrame(() => {
              for (let t of suppressTransitionsFor) {
                t.style.transition = "";
              }
            });
          });
      }

      for (let movingTab of movingTabs) {
        movingTab = elementToMove(movingTab);
        movingTab.style.width = rect.width + "px";
        // "dragtarget" contains the following rules which must only be set AFTER the above
        // elements have been adjusted. {z-index: 3 !important, position: absolute !important}
        movingTab.setAttribute("dragtarget", "");
        let marginTop = movingMarginTops.get(movingTab) || 0;
        let verticalTop = rect.top - movingTabsOffsetY - marginTop;
        if (isTabGroupLabel(tab)) {
          if (isVertical) {
            movingTab.style.top = verticalTop + "px";
          } else {
            movingTab.style.left = rect.left - movingTabsOffsetX + "px";
            movingTab.style.height = rect.height + "px";
          }
        } else if (isGrid) {
          movingTab.style.top = verticalTop + "px";
          movingTab.style.left = rect.left - movingTabsOffsetX + "px";
        } else if (isVertical) {
          movingTab.style.top = verticalTop + "px";
        } else if (this._rtlMode) {
          movingTab.style.left = rect.left - movingTabsOffsetX + "px";
        } else {
          movingTab.style.left = rect.left - movingTabsOffsetX + "px";
        }
      }

      if (movingTabs.length == 2) {
        tabStripItemElement.setAttribute("small-stack", "");
      } else if (movingTabs.length > 2) {
        tabStripItemElement.setAttribute("big-stack", "");
      }

      if (isVertical && !isGrid) {
        if (verticalPlaceholderEl) {
          verticalPlaceholderEl.style.marginBlockStart =
            verticalPlaceholderMarginTop + draggedPitch + "px";
          this.#styledDragElements.add(verticalPlaceholderEl);
        } else if (!isPinned && periphery) {
          periphery.style.marginBlockStart = draggedPitch + "px";
        } else if (
          isPinned &&
          this._tabbrowserTabs.pinnedTabsContainer.hasAttribute("overflowing")
        ) {
          let pinnedPeriphery = document.createXULElement("hbox");
          pinnedPeriphery.id = "pinned-tabs-container-periphery";
          pinnedPeriphery.style.width = "100%";
          pinnedPeriphery.style.marginBlockStart = draggedPitch + "px";
          this._tabbrowserTabs.pinnedTabsContainer.appendChild(pinnedPeriphery);
        }
      } else {
        if (
          !isPinned &&
          this._tabbrowserTabs.arrowScrollbox.hasAttribute("overflowing")
        ) {
          if (isVertical) {
            periphery.style.marginBlockStart = draggedPitch + "px";
          } else {
            periphery.style.marginInlineStart = rect.width + "px";
          }
        } else if (
          isPinned &&
          this._tabbrowserTabs.pinnedTabsContainer.hasAttribute("overflowing")
        ) {
          let pinnedPeriphery = document.createXULElement("hbox");
          pinnedPeriphery.id = "pinned-tabs-container-periphery";
          pinnedPeriphery.style.width = "100%";
          pinnedPeriphery.style.marginBlockStart = draggedPitch + "px";
          this._tabbrowserTabs.pinnedTabsContainer.appendChild(pinnedPeriphery);
        }

        let setElPosition = el => {
          let origBounds = tabsOrigBounds.get(el);
          if (isVertical && origBounds.top > rect.top) {
            el.style.top = draggedPitch + "px";
          } else if (!isVertical) {
            if (!this._rtlMode && origBounds.left > rect.left) {
              el.style.left = rect.width + "px";
            } else if (this._rtlMode && origBounds.left < rect.left) {
              el.style.left = -rect.width + "px";
            }
          }
        };

        let setGridElPosition = el => {
          let origBounds = tabsOrigBounds.get(el);
          if (!origBounds) {
            // No bounds saved for this pinned tab
            return;
          }
          // We use getBoundingClientRect and force a reflow as we need to know their new positions
          // after making the moving tabs position:absolute
          let newBounds = el.getBoundingClientRect();
          let shiftX = origBounds.x - newBounds.x;
          let shiftY = origBounds.y - newBounds.y;

          el.style.left = shiftX + "px";
          el.style.top = shiftY + "px";
        };

        // Update tabs in the same container as the dragged tabs so as not
        // to fill the space when the dragged tabs become absolute
        for (let t of dragAndDropElements) {
          let tabIsPinned = t.pinned;
          t = elementToMove(t);
          if (!t.hasAttribute("dragtarget")) {
            if (
              (!isPinned && !tabIsPinned) ||
              (tabIsPinned && isPinned && !isGrid)
            ) {
              setElPosition(t);
            } else if (isGrid && tabIsPinned && isPinned) {
              setGridElPosition(t);
            }
          }
        }

        // Handle the new tab button filling the space when the dragged tab
        // position becomes absolute
        if (!this._tabbrowserTabs.overflowing && !isPinned) {
          if (isVertical) {
            periphery.style.top = `${draggedPitch}px`;
          } else if (this._rtlMode) {
            periphery.style.left = `${-rect.width}px`;
          } else {
            periphery.style.left = `${rect.width}px`;
          }
        }
      }

      if (this._tabbrowserTabs.expandOnHover) {
        // Query the expanded width from sidebar launcher to ensure tabs aren't
        // cut off (Bug 1974037).
        const { SidebarController } = tab.documentGlobal;
        SidebarController.expandOnHoverComplete.then(async () => {
          const width = await window.promiseDocumentFlushed(
            () => SidebarController.sidebarMain.clientWidth
          );
          requestAnimationFrame(() => {
            for (const t of movingTabs) {
              t.style.width = width + "px";
            }
            // Allow scrollboxes to grow to expanded sidebar width.
            this._tabbrowserTabs.arrowScrollbox.scrollbox.style.width = "";
            this._tabbrowserTabs.pinnedTabsContainer.scrollbox.style.width = "";
          });
        });
      }
    }

    /**
     * Move together all selected tabs around the tab in param.
     */
    _moveTogetherSelectedTabs(tab) {
      let selectedElement = elementToMove(tab);
      let selectedElements = gBrowser.selectedElements;
      let tabIndex = selectedElements.indexOf(selectedElement);
      if (selectedElements.some(t => t.pinned != tab.pinned)) {
        throw new Error(
          "Cannot move together a mix of pinned and unpinned tabs."
        );
      }
      let isGrid = this._tabbrowserTabs.isContainerVerticalPinnedGrid(tab);
      let animate = !gReduceMotion;

      tab._moveTogetherSelectedTabsData = {
        finished: !animate,
      };

      tab.toggleAttribute("multiselected-move-together", true);

      let addAnimationData = movingElement => {
        movingElement._moveTogetherSelectedTabsData = {
          translateX: 0,
          translateY: 0,
          animate: true,
        };
        movingElement.toggleAttribute("multiselected-move-together", true);

        let postTransitionCleanup = () => {
          movingElement._moveTogetherSelectedTabsData.animate = false;
        };
        if (gReduceMotion) {
          postTransitionCleanup();
        } else {
          let onTransitionEnd = transitionendEvent => {
            if (
              transitionendEvent.propertyName != "transform" ||
              transitionendEvent.originalTarget != movingElement
            ) {
              return;
            }
            movingElement.removeEventListener("transitionend", onTransitionEnd);
            postTransitionCleanup();
          };

          movingElement.addEventListener("transitionend", onTransitionEnd);
        }

        let tabRect = selectedElement.getBoundingClientRect();
        let movingTabRect = movingElement.getBoundingClientRect();
        movingElement._moveTogetherSelectedTabsData.translateX =
          tabRect.x - movingTabRect.x;
        movingElement._moveTogetherSelectedTabsData.translateY =
          tabRect.y - movingTabRect.y;
      };

      let selectedIndices = selectedElements.map(t => t.elementIndex);
      let currentIndex = 0;
      let draggedRect = selectedElement.getBoundingClientRect();
      let translateX = 0;
      let translateY = 0;

      // The currentIndex represents the indexes for all visible tab strip items after the
      // selected tabs have moved together. These values make the math in _animateTabMove and
      // _animateExpandedPinnedTabMove possible and less prone to edge cases when dragging
      // multiple tabs.
      for (let unmovingTab of this._tabbrowserTabs.dragAndDropElements) {
        if (unmovingTab.multiselected) {
          unmovingTab.currentIndex = selectedElement.elementIndex;
          // Skip because this multiselected tab should
          // be shifted towards the dragged Tab.
          continue;
        }
        if (unmovingTab.elementIndex > selectedIndices[currentIndex]) {
          while (
            selectedIndices[currentIndex + 1] &&
            unmovingTab.elementIndex > selectedIndices[currentIndex + 1]
          ) {
            let currentRect = selectedElements
              .find(t => t.elementIndex == selectedIndices[currentIndex])
              .getBoundingClientRect();
            // For everything but the grid, we need to work out the shift required based
            // on the size of the tabs being dragged together.
            translateY -= currentRect.height;
            translateX -= currentRect.width;
            currentIndex++;
          }

          // Find the new index of the tab once selected tabs have moved together to use
          // for positioning and animation
          let isAfterDraggedTab =
            unmovingTab.elementIndex - currentIndex >
            selectedElement.elementIndex;
          let newIndex = isAfterDraggedTab
            ? unmovingTab.elementIndex - currentIndex
            : unmovingTab.elementIndex - currentIndex - 1;
          let newTranslateX = isAfterDraggedTab
            ? translateX
            : translateX - draggedRect.width;
          let newTranslateY = isAfterDraggedTab
            ? translateY
            : translateY - draggedRect.height;
          unmovingTab.currentIndex = newIndex;
          unmovingTab._moveTogetherSelectedTabsData = {
            translateX: 0,
            translateY: 0,
          };
          if (isGrid) {
            // For the grid, use the position of the tab with the old index to dictate the
            // translation needed for the background tab with the new index to move there.
            let unmovingTabRect = unmovingTab.getBoundingClientRect();
            let oldTabRect =
              this._tabbrowserTabs.dragAndDropElements[
                newIndex
              ].getBoundingClientRect();
            unmovingTab._moveTogetherSelectedTabsData.translateX =
              oldTabRect.x - unmovingTabRect.x;
            unmovingTab._moveTogetherSelectedTabsData.translateY =
              oldTabRect.y - unmovingTabRect.y;
          } else if (this._tabbrowserTabs.verticalMode) {
            unmovingTab._moveTogetherSelectedTabsData.translateY =
              newTranslateY;
          } else {
            unmovingTab._moveTogetherSelectedTabsData.translateX =
              newTranslateX;
          }
        } else {
          unmovingTab.currentIndex = unmovingTab.elementIndex;
        }
      }

      // Animate left or top selected tabs
      for (let i = 0; i < tabIndex; i++) {
        let movingElement = selectedElements[i];
        addAnimationData(movingElement);
      }
      // Animate right or bottom selected tabs
      for (let i = selectedElements.length - 1; i > tabIndex; i--) {
        let movingElement = selectedElements[i];
        addAnimationData(movingElement);
      }

      // Slide the relevant tabs to their new position.
      // non-moving tabs adjust for RTL
      for (let item of this._tabbrowserTabs.dragAndDropElements) {
        if (
          !tab._dragData.movingTabsSet.has(item) &&
          (item._moveTogetherSelectedTabsData?.translateX ||
            item._moveTogetherSelectedTabsData?.translateY) &&
          ((item.pinned && tab.pinned) || (!item.pinned && !tab.pinned))
        ) {
          let element = elementToMove(item);
          if (isGrid) {
            element.style.transform = `translate(${(this._rtlMode ? -1 : 1) * item._moveTogetherSelectedTabsData.translateX}px, ${item._moveTogetherSelectedTabsData.translateY}px)`;
          } else if (this._tabbrowserTabs.verticalMode) {
            element.style.transform = `translateY(${item._moveTogetherSelectedTabsData.translateY}px)`;
          } else {
            element.style.transform = `translateX(${(this._rtlMode ? -1 : 1) * item._moveTogetherSelectedTabsData.translateX}px)`;
          }
        }
      }
      // moving tabs don't adjust for RTL
      for (let item of selectedElements) {
        if (
          item._moveTogetherSelectedTabsData?.translateX ||
          item._moveTogetherSelectedTabsData?.translateY
        ) {
          let element = elementToMove(item);
          element.style.transform = `translate(${item._moveTogetherSelectedTabsData.translateX}px, ${item._moveTogetherSelectedTabsData.translateY}px)`;
        }
      }
    }

    #isAnimatingMoveTogetherSelectedTabs() {
      for (let element of gBrowser.selectedElements) {
        if (element._moveTogetherSelectedTabsData?.animate) {
          return true;
        }
      }
      return false;
    }

    finishMoveTogetherSelectedTabs(tab) {
      if (
        !tab._moveTogetherSelectedTabsData ||
        (tab._moveTogetherSelectedTabsData.finished && !gReduceMotion)
      ) {
        return;
      }

      if (tab._moveTogetherSelectedTabsData) {
        tab._moveTogetherSelectedTabsData.finished = true;
      }

      const moveSelectedTogether = () => {
        let selectedElements = gBrowser.selectedElements;
        let tabIndex = selectedElements.indexOf(tab);
        // Moving left or top tabs
        for (let i = 0; i < tabIndex; i++) {
          gBrowser.moveTabBefore(selectedElements[i], tab);
        }

        // Moving right or bottom tabs
        for (let i = selectedElements.length - 1; i > tabIndex; i--) {
          gBrowser.moveTabAfter(selectedElements[i], tab);
        }
      };
      if (window.TreeTabsDnD?.withSuppressedMoveFixup) {
        window.TreeTabsDnD.withSuppressedMoveFixup(moveSelectedTogether);
      } else {
        moveSelectedTogether();
      }

      for (let item of this._tabbrowserTabs.dragAndDropElements) {
        delete item._moveTogetherSelectedTabsData;
        item = elementToMove(item);
        item.style.transform = "";
        item.removeAttribute("multiselected-move-together");
      }
    }

    // Drag over

    _animateExpandedPinnedTabMove(event) {
      let draggedTab = event.dataTransfer.mozGetDataAt(TAB_DROP_TYPE, 0);
      let dragData = draggedTab._dragData;
      let movingTabs = dragData.movingTabs;

      dragData.animLastScreenX ??= dragData.screenX;
      dragData.animLastScreenY ??= dragData.screenY;

      let screenX = event.screenX;
      let screenY = event.screenY;

      if (
        screenY == dragData.animLastScreenY &&
        screenX == dragData.animLastScreenX
      ) {
        return;
      }

      let tabs = this._tabbrowserTabs.visibleTabs.slice(
        0,
        gBrowser.pinnedTabCount
      );

      dragData.animLastScreenY = screenY;
      dragData.animLastScreenX = screenX;

      let { width: tabWidth, height: tabHeight } =
        draggedTab.getBoundingClientRect();
      let shiftSizeX = tabWidth;
      let shiftSizeY = tabHeight;
      dragData.tabWidth = tabWidth;
      dragData.tabHeight = tabHeight;

      // Move the dragged tab based on the mouse position.
      let periphery = document.getElementById(
        "tabbrowser-arrowscrollbox-periphery"
      );
      let endScreenX = draggedTab.screenX + tabWidth;
      let endScreenY = draggedTab.screenY + tabHeight;
      let startScreenX = draggedTab.screenX;
      let startScreenY = draggedTab.screenY;
      let translateX = screenX - dragData.screenX;
      let translateY = screenY - dragData.screenY;
      let startBoundX = this._tabbrowserTabs.screenX - startScreenX;
      let startBoundY = this._tabbrowserTabs.screenY - startScreenY;
      let endBoundX =
        this._tabbrowserTabs.screenX +
        window.windowUtils.getBoundsWithoutFlushing(this._tabbrowserTabs)
          .width -
        endScreenX;
      let endBoundY = periphery.screenY - endScreenY;
      translateX = Math.min(Math.max(translateX, startBoundX), endBoundX);
      translateY = Math.min(Math.max(translateY, startBoundY), endBoundY);

      // Center the tab under the cursor if the tab is not under the cursor while dragging
      if (
        screen < draggedTab.screenY + translateY ||
        screen > draggedTab.screenY + tabHeight + translateY
      ) {
        translateY = screen - draggedTab.screenY - tabHeight / 2;
      }

      for (let tab of movingTabs) {
        tab.style.transform = `translate(${translateX}px, ${translateY}px)`;
        this.#shiftedDragElements.add(tab);
      }

      dragData.translateX = translateX;
      dragData.translateY = translateY;

      // Determine what tab we're dragging over.
      // * Single tab dragging: Point of reference is the center of the dragged tab. If that
      //   point touches a background tab, the dragged tab would take that
      //   tab's position when dropped.
      // * Multiple tabs dragging: Tabs are stacked, so we can still use the above
      //   point of reference, the center of the dragged tab.
      // * We're doing a binary search in order to reduce the amount of
      //   tabs we need to check.

      tabs = tabs.filter(t => !movingTabs.includes(t) || t == draggedTab);
      let tabCenterX = startScreenX + translateX + tabWidth / 2;
      let tabCenterY = startScreenY + translateY + tabHeight / 2;

      let shiftNumber = this._maxTabsPerRow - 1;

      let getTabShift = (tab, dropIndex) => {
        if (tab?.currentIndex == undefined) {
          tab.currentIndex = tab.elementIndex;
        }
        if (
          tab.currentIndex < draggedTab.elementIndex &&
          tab.currentIndex >= dropIndex
        ) {
          // If tab is at the end of a row, shift back and down
          let tabRow = Math.ceil((tab.currentIndex + 1) / this._maxTabsPerRow);
          let shiftedTabRow = Math.ceil(
            (tab.currentIndex + 2) / this._maxTabsPerRow
          );
          if (tab.currentIndex && tabRow != shiftedTabRow) {
            return [
              RTL_UI ? tabWidth * shiftNumber : -tabWidth * shiftNumber,
              shiftSizeY,
            ];
          }
          return [RTL_UI ? -shiftSizeX : shiftSizeX, 0];
        }
        if (
          tab.currentIndex > draggedTab.elementIndex &&
          tab.currentIndex < dropIndex
        ) {
          // If tab is not index 0 and at the start of a row, shift across and up
          let tabRow = Math.floor(tab.currentIndex / this._maxTabsPerRow);
          let shiftedTabRow = Math.floor(
            (tab.currentIndex - 1) / this._maxTabsPerRow
          );
          if (tab.currentIndex && tabRow != shiftedTabRow) {
            return [
              RTL_UI ? -tabWidth * shiftNumber : tabWidth * shiftNumber,
              -shiftSizeY,
            ];
          }
          return [RTL_UI ? shiftSizeX : -shiftSizeX, 0];
        }
        return [0, 0];
      };

      let low = 0;
      let high = tabs.length - 1;
      let newIndex = -1;
      let oldIndex = dragData.animDropElementIndex ?? draggedTab.elementIndex;

      while (low <= high) {
        let mid = Math.floor((low + high) / 2);
        if (tabs[mid] == draggedTab && ++mid > high) {
          break;
        }
        let [shiftX, shiftY] = getTabShift(tabs[mid], oldIndex);
        screenX = tabs[mid].screenX + shiftX;
        screenY = tabs[mid].screenY + shiftY;

        if (screenY + tabHeight < tabCenterY) {
          low = mid + 1;
        } else if (screenY > tabCenterY) {
          high = mid - 1;
        } else if (
          RTL_UI ? screenX + tabWidth < tabCenterX : screenX > tabCenterX
        ) {
          high = mid - 1;
        } else if (
          RTL_UI ? screenX > tabCenterX : screenX + tabWidth < tabCenterX
        ) {
          low = mid + 1;
        } else {
          newIndex = tabs[mid].currentIndex;
          break;
        }
      }

      if (newIndex >= oldIndex && newIndex < tabs.length) {
        newIndex++;
      }

      if (newIndex < 0) {
        newIndex = oldIndex;
      }

      if (newIndex == dragData.animDropElementIndex) {
        return;
      }

      dragData.animDropElementIndex = newIndex;
      dragData.dropElement = tabs[Math.min(newIndex, tabs.length - 1)];
      dragData.dropBefore = newIndex < tabs.length;

      // Shift background tabs to leave a gap where the dragged tab
      // would currently be dropped.
      for (let tab of tabs) {
        if (tab != draggedTab) {
          let [shiftX, shiftY] = getTabShift(tab, newIndex);
          tab.style.transform =
            shiftX || shiftY ? `translate(${shiftX}px, ${shiftY}px)` : "";
          if (shiftX || shiftY) {
            this.#shiftedDragElements.add(tab);
          } else {
            this.#shiftedDragElements.delete(tab);
          }
        }
      }
    }

    #clearExplicitGroupNestTarget(dragData = null) {
      if (this.#groupNestDwell?.timer) {
        clearTimeout(this.#groupNestDwell.timer);
      }
      if (this.#groupNestDwell?.dwellHintTimer) {
        clearTimeout(this.#groupNestDwell.dwellHintTimer);
      }
      this.#groupNestDwell = null;
      if (this.#groupNestPreviewGroup) {
        const container = this.#groupNestPreviewGroup.labelContainerElement;
        container?.removeAttribute("data-group-nest-dwell");
        container?.removeAttribute("data-group-nest-target");
        this.#groupNestPreviewGroup = null;
      }
      if (dragData) {
        delete dragData.groupNestTarget;
      }
    }

    #updateExplicitGroupNestTarget(event, draggedTab, dragData, getBaseRect) {
      if (!isTabGroupLabel(draggedTab) || !draggedTab.group) {
        this.#clearExplicitGroupNestTarget(dragData);
        return null;
      }
      const draggedGroup = draggedTab.group;
      const descendantSet = new Set(draggedGroup.descendantGroups);
      let hoveredGroup = null;
      const groupLabels =
        dragData.groupLabels || this._tabbrowserTabs.dragAndDropElements;
      for (const el of groupLabels) {
        if (!isTabGroupLabel(el)) {
          continue;
        }
        const grp = el.group;
        if (!grp || grp === draggedGroup || descendantSet.has(grp)) {
          continue;
        }
        const container = elementToMove(el);
        const base = getBaseRect(container);
        const shift = container._dragTargetShift || 0;
        const top = this._tabbrowserTabs.verticalMode ? base.top + shift : base.top;
        const left = this._tabbrowserTabs.verticalMode ? base.left : base.left + shift;
        const width = base.width;
        const height = base.height;
        if (width <= 0 || height <= 0) {
          continue;
        }
        const insideOuter =
          event.clientX >= left &&
          event.clientX <= left + width &&
          event.clientY >= top &&
          event.clientY <= top + height;
        if (!insideOuter) {
          continue;
        }
        const inCenter = this._tabbrowserTabs.verticalMode
          ? event.clientY >= top + height * 0.2 &&
            event.clientY <= top + height * 0.8
          : event.clientX >= left + width * 0.2 &&
            event.clientX <= left + width * 0.8;
        if (inCenter || dragData.groupNestTarget === grp) {
          hoveredGroup = grp;
          break;
        }
      }

      if (!hoveredGroup) {
        this.#clearExplicitGroupNestTarget(dragData);
        return null;
      }

      const container = hoveredGroup.labelContainerElement;
      if (this.#groupNestPreviewGroup && this.#groupNestPreviewGroup !== hoveredGroup) {
        this.#clearExplicitGroupNestTarget(dragData);
      }

      // Trigger A: Explicit modifier key (Shift or Alt) arms nesting immediately.
      if (event.shiftKey || event.altKey) {
        if (this.#groupNestDwell?.timer) {
          clearTimeout(this.#groupNestDwell.timer);
          clearTimeout(this.#groupNestDwell.dwellHintTimer);
          this.#groupNestDwell = null;
        }
        this.#groupNestPreviewGroup = hoveredGroup;
        container?.removeAttribute("data-group-nest-dwell");
        container?.setAttribute("data-group-nest-target", "true");
        dragData.groupNestTarget = hoveredGroup;
        return hoveredGroup;
      }

      // Keep already-armed target stable while pointer stays inside its header.
      if (dragData.groupNestTarget === hoveredGroup) {
        return hoveredGroup;
      }

      // Trigger B: Stationary center-zone dwell (520ms) prevents accidental nesting on fast reorder passes.
      if (
        !this.#groupNestDwell ||
        this.#groupNestDwell.group !== hoveredGroup ||
        Math.hypot(
          event.clientX - this.#groupNestDwell.x,
          event.clientY - this.#groupNestDwell.y
        ) > 6
      ) {
        if (this.#groupNestDwell?.timer) {
          clearTimeout(this.#groupNestDwell.timer);
        }
        if (this.#groupNestDwell?.dwellHintTimer) {
          clearTimeout(this.#groupNestDwell.dwellHintTimer);
        }
        container?.removeAttribute("data-group-nest-dwell");
        this.#groupNestPreviewGroup = hoveredGroup;
        const dwellState = {
          group: hoveredGroup,
          x: event.clientX,
          y: event.clientY,
          dwellHintTimer: setTimeout(() => {
            if (
              this.#groupNestDwell === dwellState &&
              hoveredGroup.isConnected &&
              this.#isMovingTab()
            ) {
              container?.setAttribute("data-group-nest-dwell", "true");
            }
          }, 150),
          timer: setTimeout(() => {
            if (
              this.#groupNestDwell === dwellState &&
              hoveredGroup.isConnected &&
              this.#isMovingTab()
            ) {
              container?.removeAttribute("data-group-nest-dwell");
              container?.setAttribute("data-group-nest-target", "true");
              dragData.groupNestTarget = hoveredGroup;
            }
          }, 520),
        };
        this.#groupNestDwell = dwellState;
      }
      return dragData.groupNestTarget || null;
    }

    // eslint-disable-next-line complexity
    _animateTabMove(event) {
      let draggedTab =
        event._draggedTab ||
        event.dataTransfer?.mozGetDataAt?.(TAB_DROP_TYPE, 0);
      let dragData = draggedTab?._dragData;
      if (!dragData) {
        return;
      }
      let movingTabs = dragData.movingTabs;
      let movingTabsSet = dragData.movingTabsSet;
      const isVertical = this._tabbrowserTabs.verticalMode;

      let isPinned = draggedTab.pinned;
      const scrollContainer =
        isVertical && isPinned
          ? this._tabbrowserTabs.pinnedTabsContainer
          : this._tabbrowserTabs.arrowScrollbox;
      let currentScrollPos;
      if (
        typeof dragData.currentScrollPos == "number" &&
        !this.#dragScrollDirty
      ) {
        currentScrollPos = dragData.currentScrollPos;
      } else {
        currentScrollPos = scrollContainer.scrollPosition;
        dragData.currentScrollPos = currentScrollPos;
        this.#dragScrollDirty = false;
      }

      const startClientPos = isVertical
        ? (dragData.clientY ?? event.clientY)
        : (dragData.clientX ?? event.clientX);
      dragData.clientX ??= event.clientX;
      dragData.clientY ??= event.clientY;
      dragData.animLastClientPos ??= startClientPos;
      let pointerPos = isVertical ? event.clientY : event.clientX;
      const modifiersMask =
        (event.shiftKey ? 1 : 0) | (event.altKey ? 2 : 0) | (event.ctrlKey ? 4 : 0);
      if (
        pointerPos == dragData.animLastClientPos &&
        modifiersMask == (dragData.animLastModifiers ?? 0) &&
        currentScrollPos == (dragData.animLastScrollPos ?? currentScrollPos)
      ) {
        return;
      }
      let screenForward =
        pointerPos == dragData.animLastClientPos
          ? (dragData.animLastForward ?? true)
          : pointerPos > dragData.animLastClientPos;
      dragData.animLastForward = screenForward;
      dragData.animLastClientPos = pointerPos;
      dragData.animLastModifiers = modifiersMask;
      dragData.animLastScrollPos = currentScrollPos;

      this._clearDragOverGroupingTimer();
      this.#clearPinnedDropIndicatorTimer();

      let numPinned = gBrowser.pinnedTabCount;
      let dragAndDropElements = this._tabbrowserTabs.dragAndDropElements;
      let tabs = dragAndDropElements.slice(
        isPinned ? 0 : numPinned,
        isPinned ? numPinned : undefined
      );

      if (this._rtlMode) {
        tabs.reverse();
      }

      let bounds = ele => window.windowUtils.getBoundsWithoutFlushing(ele);
      if (
        !dragData.baseClientRects ||
        dragData.baseElementsCount !== dragAndDropElements.length
      ) {
        const baseMap = new Map();
        const scatteredLabels = [];
        const groupLabels = [];
        for (const rawEl of dragAndDropElements) {
          const moveEl = elementToMove(rawEl);
          const r = bounds(moveEl);
          const appliedShift = moveEl._dragTargetShift || 0;
          const baseRect = {
            left: isVertical ? r.left : r.left - appliedShift,
            top: isVertical ? r.top - appliedShift : r.top,
            right: isVertical ? r.right : r.right - appliedShift,
            bottom: isVertical ? r.bottom - appliedShift : r.bottom,
            width: r.width,
            height: r.height,
          };
          baseMap.set(moveEl, baseRect);
          baseMap.set(rawEl, baseRect);
          if (isTabGroupLabel(rawEl)) {
            groupLabels.push(rawEl);
            if (rawEl.group?.noncontiguous) {
              scatteredLabels.push(rawEl);
            }
          }
        }
        const draggedMoveEl = elementToMove(draggedTab);
        let draggedBase;
        if (dragData.initialDraggedRect) {
          draggedBase = {
            left: dragData.initialDraggedRect.left,
            top: dragData.initialDraggedRect.top,
            right: dragData.initialDraggedRect.right,
            bottom: dragData.initialDraggedRect.bottom,
            width: dragData.initialDraggedRect.width,
            height: dragData.initialDraggedRect.height,
          };
        } else {
          const draggedCur = bounds(draggedMoveEl);
          const prevTranslate = dragData.translatePos || 0;
          draggedBase = {
            left: isVertical ? draggedCur.left : draggedCur.left - prevTranslate,
            top: isVertical ? draggedCur.top - prevTranslate : draggedCur.top,
            right: isVertical ? draggedCur.right : draggedCur.right - prevTranslate,
            bottom: isVertical ? draggedCur.bottom - prevTranslate : draggedCur.bottom,
            width: draggedCur.width,
            height: draggedCur.height,
          };
        }
        baseMap.set(draggedMoveEl, draggedBase);
        baseMap.set(draggedTab, draggedBase);
        dragData.baseClientRects = baseMap;
        dragData.baseScrollPos = currentScrollPos;
        dragData.baseElementsCount = dragAndDropElements.length;
        dragData.scatteredLabels = scatteredLabels;
        dragData.groupLabels = groupLabels;
        dragData.treeStripCache = null;
      }
      const scrollDelta = currentScrollPos - (dragData.baseScrollPos || 0);
      dragData.scrollDelta = scrollDelta;
      const getBaseRect = ele => {
        const moveEl =
          isTab(ele) || isSplitViewWrapper(ele) || isTabGroupLabel(ele)
            ? elementToMove(ele)
            : ele;
        const cached = dragData.baseClientRects.get(moveEl);
        if (!cached) {
          return bounds(moveEl);
        }
        if (!scrollDelta || moveEl.hasAttribute?.("dragtarget")) {
          return cached;
        }
        return isVertical
          ? {
              left: cached.left,
              top: cached.top - scrollDelta,
              right: cached.right,
              bottom: cached.bottom - scrollDelta,
              width: cached.width,
              height: cached.height,
            }
          : {
              left: cached.left - scrollDelta,
              top: cached.top,
              right: cached.right - scrollDelta,
              bottom: cached.bottom,
              width: cached.width,
              height: cached.height,
            };
      };

      let logicalForward = screenForward != this._rtlMode;
      let posProp = isVertical ? "top" : "left";
      let size = isVertical ? "height" : "width";
      let translateAxis = isVertical ? "translateY" : "translateX";
      let translateX = event.clientX - dragData.clientX;
      let translateY = event.clientY - dragData.clientY;

      // Move the dragged tab based on the mouse position without forcing synchronous layout flushes.
      let periphery = document.getElementById(
        "tabbrowser-arrowscrollbox-periphery"
      );
      const tabStripRect = bounds(this._tabbrowserTabs);
      const arrowScrollboxRect = bounds(this._tabbrowserTabs.arrowScrollbox);
      const peripheryRect = bounds(periphery);
      const draggedBaseRect = getBaseRect(draggedTab);
      let tabWidth = draggedBaseRect.width;
      let tabHeight = draggedBaseRect.height;
      let tabSize = isVertical ? tabHeight : tabWidth;
      let startPos = draggedBaseRect[posProp];
      let endPos = startPos + tabSize;
      let shiftSize =
        isVertical && dragData.initialDraggedRect?.pitch > 0
          ? dragData.initialDraggedRect.pitch
          : tabSize;
      dragData.tabWidth = tabWidth;
      dragData.tabHeight = tabHeight;
      dragData.translateX = translateX;
      dragData.translateY = translateY;
      let translate = pointerPos - startClientPos;

      // Constrain the range over which the moving tabs can move between the edge of the tabstrip and periphery.
      // Add 1 to periphery so we don't overlap it.
      let startBound = this._rtlMode
        ? peripheryRect[posProp] + peripheryRect[size] + 1 - startPos
        : tabStripRect[posProp] - startPos;
      let endBound = this._rtlMode
        ? tabStripRect[posProp] + tabStripRect[size] - endPos
        : peripheryRect[posProp] - 1 - endPos;
      translate = Math.min(Math.max(translate, startBound), endBound);

      // Center the tab under the cursor if the tab is not under the cursor while dragging
      let draggedTabAxisPos = startPos + translate;
      if (
        (pointerPos < draggedTabAxisPos && translate > startBound) ||
        (pointerPos > draggedTabAxisPos + tabSize && translate < endBound)
      ) {
        translate = pointerPos - startPos - tabSize / 2;
        // Ensure, after the above calculation, we are still within bounds
        translate = Math.min(Math.max(translate, startBound), endBound);
      }

      if (!gBrowser.pinnedTabCount && !this._dragToPinPromoCard.shouldRender) {
        if (typeof dragData.pinnedDropIndicatorMargin !== "number") {
          dragData.pinnedDropIndicatorMargin =
            parseFloat(
              window.getComputedStyle(this._pinnedDropIndicator).marginInline
            ) || 0;
        }
        let pinnedDropIndicatorMargin = dragData.pinnedDropIndicatorMargin;
        this._checkWithinPinnedContainerBounds({
          firstMovingTabScreen: startPos,
          lastMovingTabScreen: endPos,
          pinnedTabsStartEdge: this._rtlMode
            ? arrowScrollboxRect[posProp] +
              arrowScrollboxRect[size] +
              pinnedDropIndicatorMargin
            : tabStripRect[posProp],
          pinnedTabsEndEdge: this._rtlMode
            ? tabStripRect[posProp] + tabStripRect[size]
            : arrowScrollboxRect[posProp] - pinnedDropIndicatorMargin,
          translate,
          draggedTab,
        });
      }

      const movingElementsSet = new Set();
      for (let item of movingTabs) {
        item = elementToMove(item);
        movingElementsSet.add(item);
        item.style.transform = `${translateAxis}(${translate}px)`;
        this.#shiftedDragElements.add(item);
      }

      dragData.translatePos = translate;

      tabs = tabs.filter(t => !movingTabsSet.has(t) || t == draggedTab);

      let getTabShift = (item, dropElementIndex) => {
        const curIdx = item?.currentIndex ?? item?.elementIndex;
        const draggedIdx = draggedTab.currentIndex ?? draggedTab.elementIndex;
        if (curIdx < draggedIdx && curIdx >= dropElementIndex) {
          return this._rtlMode ? -shiftSize : shiftSize;
        }
        if (curIdx > draggedIdx && curIdx < dropElementIndex) {
          return this._rtlMode ? shiftSize : -shiftSize;
        }
        return 0;
      };

      let oldDropElementIndex =
        dragData.animDropElementIndex ??
        draggedTab.currentIndex ??
        draggedTab.elementIndex;

      let dropElement;
      let dropBefore;
      let newDropElementIndex;
      const useUnifiedTreeClassifier =
        isVertical &&
        !isPinned &&
        (isTab(draggedTab) || isSplitViewWrapper(draggedTab)) &&
        window.TreeTabsDnD?._isEnabled?.(this._tabbrowserTabs) &&
        typeof window.TreeTabsDnD.classifyVerticalDragOver === "function";

      if (useUnifiedTreeClassifier) {
        const classified = window.TreeTabsDnD.classifyVerticalDragOver(
          this._tabbrowserTabs,
          event,
          draggedTab,
          {
            baseClientRects: dragData.baseClientRects,
            scrollDelta,
            oldDropElementIndex,
            draggedElementIndex:
              draggedTab.currentIndex ?? draggedTab.elementIndex,
          }
        );
        dragData.treeDragClassification = classified;
        dropElement = classified.dropElement;
        dropBefore = classified.dropBefore;
        newDropElementIndex = classified.newDropElementIndex;
        dragData.targetGroup = classified.targetGroup || null;
        dragData.headerTargetGroup = classified.headerTargetGroup || null;
        dragData.dropIntoNoncontiguousGroupLabel = Boolean(
          classified.dropIntoNoncontiguousGroupLabel
        );
        dragData.shouldDropIntoCollapsedTabGroup = Boolean(
          classified.shouldDropIntoCollapsedTabGroup
        );
        delete dragData.shouldCreateGroupOnDrop;

        if (gBrowser._tabGroupsEnabled) {
          if (classified.headerTargetGroup?.labelElement) {
            this._triggerDragOverGrouping(
              classified.headerTargetGroup.labelElement
            );
            this._setDragOverGroupColor(classified.headerTargetGroup.color);
            if (this._tabbrowserTabs.hasAttribute("movingtab-addToGroup")) {
              this._tabbrowserTabs.removeAttribute("movingtab-addToGroup");
            }
          } else {
            if (this._tabbrowserTabs.hasAttribute("movingtab-group")) {
              this._tabbrowserTabs.removeAttribute("movingtab-group");
            }
            if (this.#activeGroupTarget) {
              this._resetGroupTarget();
            }
            this.#setGroupColorAttributes(classified.targetGroup?.color || null);
          }
        }
      } else {
        delete dragData.treeDragClassification;
        delete dragData.headerTargetGroup;
        delete dragData.targetGroup;

        function greatestOverlap(p1, s1, p2, s2) {
          let overlapSize;
          if (p1 < p2) {
            overlapSize = p1 + s1 - p2;
          } else {
            overlapSize = p2 + s2 - p1;
          }
          if (overlapSize <= 0) {
            return 0;
          }
          let overlapPercent = Math.max(overlapSize / s1, overlapSize / s2);
          return Math.min(overlapPercent, 1);
        }

        let getOverlappedElement = () => {
          let point = (screenForward ? endPos : startPos) + translate;
          let low = 0;
          let high = tabs.length - 1;
          while (low <= high) {
            let mid = Math.floor((low + high) / 2);
            if (tabs[mid] == draggedTab && ++mid > high) {
              break;
            }
            let element = tabs[mid];
            let baseRect = getBaseRect(element);
            let elemPos =
              baseRect[posProp] + getTabShift(element, oldDropElementIndex);

            if (elemPos > point) {
              high = mid - 1;
            } else if (elemPos + baseRect[size] < point) {
              low = mid + 1;
            } else {
              return element;
            }
          }
          return null;
        };

        const explicitGroupNestTarget = this.#updateExplicitGroupNestTarget(
          event,
          draggedTab,
          dragData,
          getBaseRect
        );

        dropElement = getOverlappedElement();

        if (dropElement) {
          newDropElementIndex =
            dropElement?.currentIndex ?? dropElement.elementIndex;
        } else {
          newDropElementIndex = oldDropElementIndex;
          let lastPossibleDropElement = this._rtlMode
            ? tabs.find(t => t != draggedTab)
            : tabs.findLast(t => t != draggedTab);
          let maxElementIndexForDropElement =
            lastPossibleDropElement?.currentIndex ??
            lastPossibleDropElement?.elementIndex;
          if (Number.isInteger(maxElementIndexForDropElement)) {
            let index = Math.min(
              oldDropElementIndex,
              maxElementIndexForDropElement
            );
            let oldDropElementCandidate = this._tabbrowserTabs.dragAndDropElements
              .filter(t => !movingTabsSet.has(t) || t == draggedTab)
              .at(index);
            if (!movingTabsSet.has(oldDropElementCandidate)) {
              dropElement = oldDropElementCandidate;
            }
          }
        }

        let moveOverThreshold;
        let overlapPercent;
        if (dropElement) {
          let dropBaseRect = getBaseRect(dropElement);
          let dropElementStart = dropBaseRect[posProp];
          let dropElementPos =
            dropElementStart + getTabShift(dropElement, oldDropElementIndex);
          let dropElementSize = dropBaseRect[size];
          let firstMovingTabPos = startPos + translate;
          overlapPercent = greatestOverlap(
            firstMovingTabPos,
            shiftSize,
            dropElementPos,
            dropElementSize
          );

          moveOverThreshold = gBrowser._tabGroupsEnabled
            ? Services.prefs.getIntPref(
                "browser.tabs.dragDrop.moveOverThresholdPercent"
              ) / 100
            : 0.5;
          moveOverThreshold = Math.min(1, Math.max(0, moveOverThreshold));
          let shouldMoveOver = overlapPercent > moveOverThreshold;
          if (logicalForward && shouldMoveOver) {
            newDropElementIndex++;
          } else if (!logicalForward && !shouldMoveOver) {
            newDropElementIndex++;
            if (newDropElementIndex > oldDropElementIndex) {
              newDropElementIndex = oldDropElementIndex;
            }
          }

          dropElementPos =
            dropElementStart + getTabShift(dropElement, newDropElementIndex);
          overlapPercent = greatestOverlap(
            firstMovingTabPos,
            shiftSize,
            dropElementPos,
            dropElementSize
          );
          dropBefore = firstMovingTabPos < dropElementPos;
          if (this._rtlMode) {
            dropBefore = !dropBefore;
          }

          // If dragging a group over another group (unless explicit group-into-group
          // is armed), keep it as sibling group reorder rather than accidental nesting.
          if (
            !explicitGroupNestTarget &&
            isTabGroupLabel(draggedTab) &&
            dropElement?.group &&
            (!dropElement.group.noncontiguous || isTabGroupLabel(dropElement)) &&
            (!dropElement.group.collapsed ||
              (dropElement.group.collapsed && dropElement.group.hasActiveTab))
          ) {
            let overlappedGroup = dropElement.group;

            if (isTabGroupLabel(dropElement)) {
              dropBefore = true;
              newDropElementIndex =
                dropElement?.currentIndex ?? dropElement.elementIndex;
            } else {
              dropBefore = false;
              let lastVisibleTabInGroup =
                overlappedGroup.tabsAndSplitViews.findLast(ele => ele.visible);
              if (lastVisibleTabInGroup) {
                newDropElementIndex =
                  (lastVisibleTabInGroup?.currentIndex ??
                    lastVisibleTabInGroup.elementIndex) + 1;
              }
            }

            dropElement = overlappedGroup;
          }

          // Constrain drop direction at the boundary between pinned and
          // unpinned tabs so that they don't mix together.
          let isOutOfBounds = isPinned
            ? dropElement.elementIndex >= numPinned
            : dropElement.elementIndex < numPinned;
          if (isOutOfBounds) {
            // Drop after last pinned tab
            dropElement = this._tabbrowserTabs.dragAndDropElements[numPinned - 1];
            dropBefore = false;
          }
        }

        const treeParent = explicitGroupNestTarget
          ? null
          : window.TreeTabsDnD?.getAttachTarget?.(
              this._tabbrowserTabs,
              event,
              draggedTab
            );
        if (explicitGroupNestTarget) {
          dropElement = explicitGroupNestTarget;
          dropBefore = false;
          newDropElementIndex = oldDropElementIndex;
        } else if (treeParent) {
          dropElement = treeParent.splitview || treeParent;
          dropBefore = false;
          newDropElementIndex = oldDropElementIndex;
        }

        delete dragData.dropIntoNoncontiguousGroupLabel;
        if (
          !treeParent &&
          !explicitGroupNestTarget &&
          gBrowser._tabGroupsEnabled &&
          (isTab(draggedTab) || isSplitViewWrapper(draggedTab)) &&
          !isPinned
        ) {
          const scatteredLabel = (dragData.scatteredLabels || []).find(el => {
            if (!el.group?.noncontiguous) {
              return false;
            }
            const container = elementToMove(el);
            const base = getBaseRect(container);
            const shift = container._dragTargetShift || 0;
            if (isVertical) {
              const top = base.top + shift;
              return (
                base.height > 0 &&
                event.clientY >= top + base.height * 0.25 &&
                event.clientY <= top + base.height * 0.75
              );
            }
            const left = base.left + shift;
            return (
              base.width > 0 &&
              event.clientX >= left + base.width * 0.25 &&
              event.clientX <= left + base.width * 0.75
            );
          });
          if (scatteredLabel) {
            dropElement = scatteredLabel;
            dropBefore = false;
            newDropElementIndex =
              scatteredLabel.group.tabs[0]?.elementIndex ??
              scatteredLabel.elementIndex;
            dragData.dropIntoNoncontiguousGroupLabel = true;
            dragData.targetGroup = scatteredLabel.group;
          }
        }

        if (
          gBrowser._tabGroupsEnabled &&
          (isTab(draggedTab) || isSplitViewWrapper(draggedTab)) &&
          !isPinned &&
          (!numPinned || newDropElementIndex >= numPinned)
        ) {
          let dragOverGroupingThreshold = 1 - moveOverThreshold;
          let groupingDelay = Services.prefs.getIntPref(
            "browser.tabs.dragDrop.createGroup.delayMS"
          );

          // When dragging tab(s) over an ungrouped tab, signal to the user
          // that dropping the tab(s) will create a new tab group.
          let shouldCreateGroupOnDrop =
            Services.prefs.getBoolPref(
              "browser.tabs.dragDrop.createGroup.enabled"
            ) &&
            !window.TreeTabsDnD?._isEnabled?.(this._tabbrowserTabs) &&
            !movingTabsSet.has(dropElement) &&
            (isTab(dropElement) || isSplitViewWrapper(dropElement)) &&
            !dropElement?.group &&
            overlapPercent > dragOverGroupingThreshold;

          // When dragging tab(s) over a collapsed tab group label, signal to the
          // user that dropping the tab(s) will add them to the group.
          let shouldDropIntoCollapsedTabGroup =
            isTabGroupLabel(dropElement) &&
            dropElement.group.collapsed &&
            !dragData.dropIntoNoncontiguousGroupLabel &&
            overlapPercent > dragOverGroupingThreshold;

          if (shouldCreateGroupOnDrop) {
            this._dragOverGroupingTimer = setTimeout(() => {
              this._triggerDragOverGrouping(dropElement);
              dragData.shouldCreateGroupOnDrop = true;
              this._setDragOverGroupColor(dragData.tabGroupCreationColor);
            }, groupingDelay);
          } else if (shouldDropIntoCollapsedTabGroup) {
            this._dragOverGroupingTimer = setTimeout(() => {
              this._triggerDragOverGrouping(dropElement);
              dragData.shouldDropIntoCollapsedTabGroup = true;
              this._setDragOverGroupColor(dropElement.group.color);
            }, groupingDelay);
          } else {
            if (this._tabbrowserTabs.hasAttribute("movingtab-group")) {
              this._tabbrowserTabs.removeAttribute("movingtab-group");
            }
            if (this.#activeGroupTarget) {
              this._resetGroupTarget();
            }

            delete dragData.shouldCreateGroupOnDrop;
            delete dragData.shouldDropIntoCollapsedTabGroup;

            // Default to dropping into `dropElement`'s tab group, if it exists
            // as a contiguous wrapper (or its group label).
            let dropElementGroup =
              dropElement?.group &&
              (!dropElement.group.noncontiguous || isTabGroupLabel(dropElement))
                ? dropElement.group
                : null;
            let colorCode = dropElementGroup?.color;

            let lastUnmovingTabInGroup = dropElementGroup?.tabs.findLast(
              t => !movingTabsSet.has(t)
            );
            if (
              isTab(dropElement) &&
              dropElementGroup &&
              dropElement == lastUnmovingTabInGroup &&
              !dropBefore &&
              overlapPercent < dragOverGroupingThreshold
            ) {
              // Dragging tab over the last tab of a tab group, but not enough
              // for it to drop into the tab group. Drop it after the tab group instead.
              dropElement = dropElementGroup;
              colorCode = undefined;
            } else if (isTabGroupLabel(dropElement)) {
              if (dropBefore) {
                // Dropping right before the tab group.
                dropElement = dropElementGroup;
                colorCode = undefined;
              } else if (
                dropElementGroup.collapsed &&
                !dragData.dropIntoNoncontiguousGroupLabel
              ) {
                // Dropping right after the collapsed tab group.
                dropElement = dropElementGroup;
                colorCode = undefined;
              } else if (!dropElementGroup.noncontiguous) {
                // Dropping right before the first tab in the tab group.
                dropElement = dropElementGroup.tabs[0];
                dropBefore = true;
              }
            }
            if (colorCode && dropElementGroup) {
              dragData.targetGroup = dropElementGroup;
            }
            this.#setGroupColorAttributes(colorCode);
          }
        }
      }

      if (
        newDropElementIndex == oldDropElementIndex &&
        dropBefore == dragData.dropBefore &&
        dropElement == dragData.dropElement
      ) {
        return;
      }

      dragData.dropElement = dropElement;
      dragData.dropBefore = dropBefore;
      dragData.animDropElementIndex = newDropElementIndex;

      // Delta-only shift updates: touch only elements whose target shift changed.
      const stationaryTreeStrip =
        window.TreeTabsDnD?.isStationaryStripEnabled?.(this._tabbrowserTabs);
      if (stationaryTreeStrip) {
        for (const el of [...this.#shiftedDragElements]) {
          if (!movingElementsSet.has(el)) {
            el._dragTargetShift = 0;
            delete el._dragShiftIndex;
            el.style.transform = "";
            this.#shiftedDragElements.delete(el);
          }
        }
      } else {
        const draggedIdx = draggedTab.currentIndex ?? draggedTab.elementIndex;
        const wantMin =
          newDropElementIndex < draggedIdx
            ? newDropElementIndex
            : newDropElementIndex > draggedIdx
              ? draggedIdx + 1
              : 1;
        const wantMax =
          newDropElementIndex < draggedIdx
            ? draggedIdx - 1
            : newDropElementIndex > draggedIdx
              ? newDropElementIndex - 1
              : 0;
        const wantShift =
          newDropElementIndex < draggedIdx
            ? this._rtlMode
              ? -shiftSize
              : shiftSize
            : newDropElementIndex > draggedIdx
              ? this._rtlMode
                ? shiftSize
                : -shiftSize
              : 0;

        for (const el of [...this.#shiftedDragElements]) {
          if (movingElementsSet.has(el)) {
            continue;
          }
          const elIdx = el._dragShiftIndex;
          if (
            wantShift === 0 ||
            elIdx === undefined ||
            elIdx < wantMin ||
            elIdx > wantMax
          ) {
            el._dragTargetShift = 0;
            delete el._dragShiftIndex;
            el.style.transform = "";
            this.#shiftedDragElements.delete(el);
          } else if (el._dragTargetShift !== wantShift) {
            el._dragTargetShift = wantShift;
            el.style.transform = `${translateAxis}(${wantShift}px)`;
          }
        }

        if (wantShift !== 0 && wantMin <= wantMax) {
          const transformStr = `${translateAxis}(${wantShift}px)`;
          let startPosIdx = 0;
          if (!this._rtlMode) {
            let lo = 0;
            let hi = tabs.length - 1;
            while (lo <= hi) {
              let mid = (lo + hi) >> 1;
              let idx = tabs[mid].currentIndex ?? tabs[mid].elementIndex;
              if (idx < wantMin) {
                lo = mid + 1;
              } else {
                hi = mid - 1;
              }
            }
            startPosIdx = lo;
          }
          for (let i = startPosIdx; i < tabs.length; i++) {
            let item = tabs[i];
            if (item == draggedTab) {
              continue;
            }
            let idx = item.currentIndex ?? item.elementIndex;
            if (!this._rtlMode && idx > wantMax) {
              break;
            }
            if (idx < wantMin || idx > wantMax) {
              continue;
            }
            let moveEl = elementToMove(item);
            moveEl._dragShiftIndex = idx;
            if ((moveEl._dragTargetShift || 0) !== wantShift) {
              moveEl._dragTargetShift = wantShift;
              moveEl.style.transform = transformStr;
            }
            this.#shiftedDragElements.add(moveEl);
          }
        }
      }
    }

    _checkWithinPinnedContainerBounds({
      firstMovingTabScreen,
      lastMovingTabScreen,
      pinnedTabsStartEdge,
      pinnedTabsEndEdge,
      translate,
      draggedTab,
    }) {
      // Display the pinned drop indicator based on the position of the moving tabs.
      // If the indicator is not yet shown, display once we are within a pinned tab width/height
      // distance.
      let firstMovingTabPosition = firstMovingTabScreen + translate;
      let lastMovingTabPosition = lastMovingTabScreen + translate;
      // Approximation of half pinned tabs width and height in horizontal or grid mode (40) is a sufficient
      // buffer to display the pinned drop indicator slightly before dragging over it. Exact value is
      // not necessary.
      let buffer = 20;
      let inPinnedRange = this._rtlMode
        ? lastMovingTabPosition >= pinnedTabsStartEdge
        : firstMovingTabPosition <= pinnedTabsEndEdge;
      let inVisibleRange = this._rtlMode
        ? lastMovingTabPosition >= pinnedTabsStartEdge - buffer
        : firstMovingTabPosition <= pinnedTabsEndEdge + buffer;
      let isVisible = this._pinnedDropIndicator.hasAttribute("visible");
      let isInteractive = this._pinnedDropIndicator.hasAttribute("interactive");

      if (
        this.#pinnedDropIndicatorTimeout &&
        !inPinnedRange &&
        !inVisibleRange &&
        !isVisible &&
        !isInteractive
      ) {
        this.#resetPinnedDropIndicator();
      } else if (
        isTab(draggedTab) &&
        ((inVisibleRange && !isVisible) || (inPinnedRange && !isInteractive))
      ) {
        // On drag into pinned container
        let tabbrowserTabsRect = window.windowUtils.getBoundsWithoutFlushing(
          this._tabbrowserTabs
        );
        if (!this._tabbrowserTabs.verticalMode) {
          // The tabbrowser container expands with the expansion of the
          // drop indicator - prevent that by setting maxWidth first.
          this._tabbrowserTabs.style.maxWidth = tabbrowserTabsRect.width + "px";
        }
        if (isVisible) {
          this._pinnedDropIndicator.setAttribute("interactive", "");
        } else if (!this.#pinnedDropIndicatorTimeout) {
          let interactionDelay = Services.prefs.getIntPref(
            "browser.tabs.dragDrop.pinInteractionCue.delayMS"
          );
          this.#pinnedDropIndicatorTimeout = setTimeout(() => {
            if (this.#isMovingTab()) {
              this._pinnedDropIndicator.setAttribute("visible", "");
              this._pinnedDropIndicator.setAttribute("interactive", "");
            }
          }, interactionDelay);
        }
      } else if (!inPinnedRange) {
        this._pinnedDropIndicator.removeAttribute("interactive");
      }
    }

    #clearPinnedDropIndicatorTimer() {
      if (this.#pinnedDropIndicatorTimeout) {
        clearTimeout(this.#pinnedDropIndicatorTimeout);
        this.#pinnedDropIndicatorTimeout = null;
      }
    }

    #resetPinnedDropIndicator() {
      this.#clearPinnedDropIndicatorTimer();
      this._pinnedDropIndicator.removeAttribute("visible");
      this._pinnedDropIndicator.removeAttribute("interactive");
    }

    finishAnimateTabMove() {
      this.#cancelPendingDragOver();
      this.#stopTrackingDragScroll();
      this.#clearExplicitGroupNestTarget();
      if (!this.#isMovingTab()) {
        return;
      }

      this.#setMovingTabMode(false);

      this._resetGroupTarget();
      if (this.#shiftedDragElements.size) {
        for (let el of this.#shiftedDragElements) {
          delete el._dragTargetShift;
          delete el._dragShiftIndex;
          el.style.transform = "";
        }
        this.#shiftedDragElements.clear();
      }
      this._tabbrowserTabs.removeAttribute("movingtab-group");
      this._tabbrowserTabs.removeAttribute("movingtab-ungroup");
      this._tabbrowserTabs.removeAttribute("movingtab-addToGroup");
      this._setDragOverGroupColor(null);
      this._clearDragOverGroupingTimer();
      this.#resetPinnedDropIndicator();
    }

    // Drop

    // If the tab is dropped in another window, we need to pass in the original window document
    _resetTabsAfterDrop(draggedTabDocument = document) {
      this.#cancelPendingDragOver();
      this.#stopTrackingDragScroll();
      this.#clearExplicitGroupNestTarget();
      if (this._tabbrowserTabs.expandOnHover) {
        // Re-enable MousePosTracker after dropping
        MousePosTracker.addListener(document.defaultView.SidebarController);
      }

      let pinnedDropIndicator = draggedTabDocument.getElementById(
        "pinned-drop-indicator"
      );
      let draggedTabContainer =
        draggedTabDocument.documentGlobal.gBrowser.tabContainer;
      pinnedDropIndicator.removeAttribute("visible");
      pinnedDropIndicator.removeAttribute("interactive");
      draggedTabContainer.style.maxWidth = "";
      const resetStyledEl = el => {
        el.style.width = "";
        el.style.maxWidth = "";
        el.style.height = "";
        el.style.left = "";
        el.style.top = "";
        el.style.marginBlockStart = "";
        el.style.pointerEvents = "";
        delete el._dragTargetShift;
        delete el._dragShiftIndex;
        el.removeAttribute("dragtarget");
        el.removeAttribute("small-stack");
        el.removeAttribute("big-stack");
        el.removeAttribute("data-group-nest-dwell");
        el.removeAttribute("data-group-nest-target");
      };
      if (
        this.#styledDragDocument === draggedTabDocument &&
        this.#styledDragElements.size
      ) {
        for (const el of this.#styledDragElements) {
          resetStyledEl(el);
        }
        this.#styledDragElements.clear();
        this.#styledDragDocument = null;
      } else {
        for (let tab of draggedTabDocument.getElementsByClassName("tabbrowser-tab")) {
          resetStyledEl(tab);
        }
        for (let label of draggedTabDocument.getElementsByClassName(
          "tab-group-label-container"
        )) {
          resetStyledEl(label);
        }
        for (let group of draggedTabContainer.getElementsByTagName("tab-group")) {
          group.style.marginBlockStart = "";
        }
        for (let splitviewWrapper of draggedTabContainer.getElementsByTagName(
          "tab-split-view-wrapper"
        )) {
          resetStyledEl(splitviewWrapper);
        }
      }
      for (let label of draggedTabContainer.getElementsByClassName(
        "tab-group-label"
      )) {
        delete label.currentIndex;
      }
      let periphery = draggedTabDocument.getElementById(
        "tabbrowser-arrowscrollbox-periphery"
      );
      periphery.style.marginBlockStart = "";
      periphery.style.marginInlineStart = "";
      periphery.style.left = "";
      periphery.style.top = "";
      let pinnedTabsContainer = draggedTabDocument.getElementById(
        "pinned-tabs-container"
      );
      let pinnedPeriphery = draggedTabDocument.getElementById(
        "pinned-tabs-container-periphery"
      );
      pinnedPeriphery && pinnedTabsContainer.removeChild(pinnedPeriphery);
      pinnedTabsContainer.removeAttribute("dragActive");
      pinnedTabsContainer.style.minHeight = "";
      draggedTabDocument.defaultView.SidebarController.updatePinnedTabsHeightOnResize();
      pinnedTabsContainer.scrollbox.style.height = "";
      pinnedTabsContainer.scrollbox.style.width = "";
      let arrowScrollbox = draggedTabDocument.getElementById(
        "tabbrowser-arrowscrollbox"
      );
      arrowScrollbox.scrollbox.style.height = "";
      arrowScrollbox.scrollbox.style.width = "";
    }

    /**
     * @param {DragEvent} event
     * @returns {typeof DataTransfer.prototype.dropEffect}
     */
    getDropEffectForTabDrag(event) {
      var dt = event.dataTransfer;

      let isMovingTab = dt.mozItemCount > 0;
      for (let i = 0; i < dt.mozItemCount; i++) {
        // tabs are always added as the first type
        let types = dt.mozTypesAt(0);
        if (types[0] != TAB_DROP_TYPE) {
          isMovingTab = false;
          break;
        }
      }

      if (isMovingTab) {
        let sourceNode = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
        if (
          (isTab(sourceNode) ||
            isTabGroupLabel(sourceNode) ||
            isSplitViewWrapper(sourceNode)) &&
          sourceNode.documentGlobal.isChromeWindow &&
          sourceNode.ownerDocument.documentElement.getAttribute("windowtype") ==
            "navigator:browser"
        ) {
          // Do not allow transfering a private tab to a non-private window
          // and vice versa.
          if (
            PrivateBrowsingUtils.isWindowPrivate(window) !=
            PrivateBrowsingUtils.isWindowPrivate(sourceNode.documentGlobal)
          ) {
            return "none";
          }

          if (
            window.gMultiProcessBrowser !=
            sourceNode.documentGlobal.gMultiProcessBrowser
          ) {
            return "none";
          }

          if (
            window.gFissionBrowser != sourceNode.documentGlobal.gFissionBrowser
          ) {
            return "none";
          }

          return dt.dropEffect == "copy" ? "copy" : "move";
        }
      }

      if (Services.droppedLinkHandler.canDropLink(event, true)) {
        return "link";
      }
      return "none";
    }
  };
}
