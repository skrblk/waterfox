# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

group-properties-scattered =
    .label = Keep members in their own positions
group-properties-scattered-help = Tabs can belong to this group wherever they are in the tab strip. Turning this off gathers them together. A previous group may also switch to this mode to preserve tab positions.
group-properties-strict =
    .label = Restrict new tabs from this group
group-properties-strict-help = Keeps new tabs opened from this group outside unless matched by Allowed destinations. Later navigation in the same tab stays in the group.
group-properties-allow = Allowed destinations (when restricted)
group-properties-block = Blocked destinations
group-properties-pattern-help = Blocked destinations never auto-join when opened from inside this group, even when restriction is off, and do not prevent manually adding tabs to the group. One hostname or URL pattern per line, e.g. example.com, =example.com (exact host), or https://example.com/work/*.
group-properties-apply =
    .label = Apply rules
group-properties-invalid = A URL pattern is invalid. Check the marked list; the previous rules are still in effect.
