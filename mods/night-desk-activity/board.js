import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { openOverlay } from "herdr";

// Pixel mailbox with a raised flag when there are unread results.
function mailbox(unread) {
  const box = div().w(33).h(30).relative().flex_none();
  function pixel(x,y,w,h,ink) { box.child(div().absolute().left(x).top(y).w(w).h(h).bg(ink)); }
  pixel(10,24,14,3,"#0d1226");
  pixel(14,18,5,9,"#857b9c");
  pixel(6,6,20,17,"#080f21");
  pixel(3,9,26,14,"#080f21");
  pixel(7,7,18,13,"#e38187");
  pixel(5,10,22,11,"#b24c63");
  pixel(6,11,11,9,"#381e3c");
  pixel(8,8,7,4,"#ed9e8d");
  pixel(17,9,8,2,"#ffbaa0");
  pixel(20,unread ? 3 : 13,2,unread ? 13 : 5,"#ffdca0");
  pixel(22,unread ? 3 : 14,7,5,unread ? "#ff6a70" : "#985366");
  pixel(19,13,4,4,"#fad575");
  pixel(3,20,15,2,"#ec8491");
  if (unread) {
    pixel(3,13,13,7,"#fff2ce");
    pixel(3,13,13,1,"#ffd198");
    for (let i=0;i<3;i++) { pixel(4+2*i,14+i,2,1,"#ab735d");pixel(13-2*i,14+i,2,1,"#ab735d"); }
  }
  return box;
}

function stat(label, value, color) {
  return v_flex().min_w(0).flex_1().items_center().gap(2)
    .child(div().font_semibold().text_size(17).text_color(color).child(value == null ? "–" : String(value)))
    .child(div().text_size(10.5).text_color("#c6cde6").child(label));
}

export function scoreboard(report, width) {
  const narrow = width < 204;
  const mail = h_flex().id("office-inbox").flex_none().items_center().gap(3).px(4).h(43).rounded(5)
    .cursor_pointer().bg(report.unread ? "#442c42" : "#23263f").hover(s => s.bg("#3f425e"))
    .tooltip("완료함 열기 · 미확인 " + report.unread + "건")
    .on_click(() => openOverlay({mod:"night-desk-status",kind:"window",key:"night-desk-inbox",
      width:440,height:460,props:{inbox:true}}))
    .child(mailbox(report.unread))
    .when(!narrow, el => el.child(v_flex().gap(1).items_center()
      .child(div().text_size(13).font_semibold().text_color("#ffcd9a").child(report.unread > 99 ? "99+" : String(report.unread)))
      .child(div().text_size(10).text_color("#e8cfdb").child("Mail"))));
  const digits = h_flex().id("office-counts").flex_1().min_w(0).items_center()
    .tooltip(report.finished == null ? "완료 기록을 확인할 수 없습니다" :
      "오늘 완료한 로컬 Codex 메인 답변 · 전체 작업공간에서 작업 중인 에이전트")
    .child(stat(narrow ? "Done" : "Done today",report.finished,"#a6e3a1"))
    .child(div().w(1).h(25).bg("#3f4563"))
    .child(stat(narrow ? "Live" : "Working",report.working,"#89b4fa"));
  return v_flex().id("office-board").mx(narrow?4:9).mb(6).px(narrow?4:8).py(6).gap(5)
    .rounded(7).flex_none().border_1().border_color("#474e6b").bg("#11162a")
    .child(h_flex().items_center().gap(6)
      .child(div().size(5).bg(report.shift==="Night" ? "#cba6f7" : "#f9cf93"))
      .child(div().text_size(10.5).font_semibold().text_color("#ccd5f2").child(report.shift))
      .child(div().flex_1()).child(div().text_size(11).text_color("#b7c4eb").child(report.clock)))
    .child(h_flex().items_center().gap(4).child(digits).child(mail));
}
