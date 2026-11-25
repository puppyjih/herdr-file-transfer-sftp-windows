import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, theme, window } from "herdr";

function sidebarWidth(node) {
  if (node?.id === "sidebar") return node.size?.px;
  for (const child of node?.children ?? []) {
    const width = sidebarWidth(child);
    if (width !== undefined) return width;
  }
}

function logo() {
  const pixels = [
    [12, 5, 5, 3, "#f3d692"], [9, 8, 5, 8, "#f3d692"],
    [12, 14, 10, 3, "#f3d692"], [15, 17, 4, 2, "#bba774"],
    [23, 7, 2, 2, "#b2c8ff"], [25, 11, 2, 2, "#b2c8ff"],
    [6, 24, 20, 2, "#84b2e8"], [9, 26, 2, 3, "#657daf"], [21, 26, 2, 3, "#657daf"],
  ];
  return div().relative().size(33).flex_none().rounded(6).border_1().border_color("#4b5879").bg("#242d48")
    .children(pixels.map(([x, y, width, height, color]) => div().absolute().left(x).top(y).w(width).h(height).bg(color)));
}

export default class NightDeskBrand extends View {
  iconButton(id, label, path, action, t) {
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).cursor_pointer().hover(style => style.bg(t.hover).text_color(t.foreground))
      .tooltip(label).on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click(action).child(svg("mods/workspace-chrome/" + path + ".svg").size(15));
  }

  render() {
    const t = theme();
    const collapsed = (sidebarWidth(layout()) ?? 268) < 160;
    const mac = window()?.platform === "macos";
    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 12).pr(collapsed ? 0 : 9).gap(4).items_center()
      .when(mac && !window()?.fullscreen && !collapsed, bar => bar.pl(76))
      .when(!collapsed, bar => bar
        .child(h_flex().flex_1().min_w(0).gap(8).items_center().child(logo())
          .child(div().min_w(0).truncate().font_semibold().text_size(14).text_color(t.foreground).child("Night Desk")))
        .child(this.iconButton("night-desk-find", "Find workspace", "search", () => run("mod.open", { name: "picker" }), t)))
      .when(!collapsed || !mac, bar => bar.child(this.iconButton("night-desk-sidebar", "Toggle sidebar", "sidebar",
        () => run("layout.toggle", { id: "sidebar" }), t)));
  }
}
