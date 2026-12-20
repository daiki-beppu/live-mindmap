// Popover はパネルの位置を trigger の button から決めるので、「?」のボタンは出さず、マップの右上に大きさのない button を置く（見た目と tab の順は変えない）
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Popover } from "effect/ui/kit";
import { keyListRows, type Screen } from "./table.ts";

const KEY_LIST_ID = "key-list";

export const keyListView = <Message>(
  h: Html.H<Message>,
  open: boolean,
  screen: Screen,
  onClose: () => Message,
  room = false,
): View.Content<Message, Html.Host> =>
  Popover(h, {
    key: KEY_LIST_ID,
    props: { open, modal: false, side: "bottom", align: "end", topLayer: false, initialFocus: false, finalFocus: false },
    onEmit: (event) => (event._tag === "RequestedClose" ? onClose() : undefined),
    view: (parts) =>
      parts.mounted
        ? h.div.class("key-list__anchor").children(
            parts.trigger({ element: h.button.class("key-list__trigger").attr("tabindex", "-1").attr("aria-hidden", "true") }),
            parts.positioner(
              h.div.class("ui-positioner").children(
                parts.popup(
                  h.div.class("key-list").children(
                    keyListRows(screen).filter((row) => !room || !row.bindings.some(({ key }) => key === "M" || key === "R")).map((row) =>
                      h.p.key(row.keys).class("key-list__row").children(h.span.class("key-list__keys").children(row.keys), ` ${row.action}`),
                    ),
                  ),
                ),
              ),
            ),
          )
        : h.div.class("key-list__anchor"),
  });
