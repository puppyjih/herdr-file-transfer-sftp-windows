"""Local, read-only projection of saved Codex answers into short work updates."""
import json
import re
import sqlite3
import sys
import unicodedata
from contextlib import closing
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / "data"
CATALOG = DATA / "night-desk-topics.json"
KEYS = ("progress", "issue", "next")
LABEL = re.compile(
    r"^(진행(?: 상황| 현황| 내용)?|작업 결과|결과|완료|현황|문제(?:점)?|이슈|남은 문제|주의|제약|"
    r"다음(?: 단계|에 할 일| 할 일| 작업| 조치)?|할 일|후속 작업|TODO|Progress|Issue|Next(?: steps)?)"
    r"\s*(?:[·:：—–-]\s*|$)", re.I)
NEGATIVE = re.compile(r"미확인|미해결|미검증|미시험|미완료|미지원|불가|불안정|부족|실패(?!율|하면)|오검출|누락|"
                      r"오류|에러|시간 초과|아직|막혀|막힘|남아|남았|않았|못했|불일치|우려|안 됨|안 되|한계|미적용|위험|"
                      r"미검출|지연|실행 불|발생(?!률)|중단|보류|재발|미완|미동작|잘못|불량|끊김|문제가|안 됩니다|되지 않")
POSITIVE = re.compile(r"완료|통과|성공(?!률)|반영|적용|배포|설치|구현|수정|추가|개선|검증|확인|재현|"
                      r"측정|정상|연결|전환|변경|비교|복원|결정|해결|조사|분석|정리|작성|제거|일치|선정|진행|설계|제작|만들었|구축|채택|선정|검토")
ACTION = re.compile(r"^(?:다음(?:에|은|으로|에는| 단계| 작업)|이후 |먼저 |우선 )|"
                    r"해야 (?:합|해|돼|할)|필요(?:합|해|합니다|하|가|[. ]|$)|권장|추천|우선(?:입|이)|예정|하면 (?:됩|돼|좋)")
CLEAR = re.compile(r"(?:문제|이슈|오류|실패|장애|결함|차단|미해결|오검출|누락|보류).{0,12}(?:없|0건|해소|해결|수정(?!이 필요| 필요))|모두 (?:정상|통과)")
LINK = re.compile(r"!?\[([^\]\n]*)\]\((?:<[^>\n]+>|[^)\n]*)\)")
LEADING = re.compile(r"^(?:(?:맞아(?:요)?|응|네|알겠습니다|죄송합니다|확인해\s*보니|결론부터 말하면|다만|현재|지금은|특히|이번에는|추가로|우선|먼저|오늘은|방금|제가|내가|그래서)[.,\s]+)+")
ENDINGS = [
    (r"하지 못(?:했습니다|했어요|했어)$", " 못함"),
    (r"하지 않(?:았습니다|았어요|았어)$", " 안 함"),
    (r"만들(?:었습니다|었어요|었어)$", "제작"),
    (r"하는 (?:방향|방법|구성)(?:을|를)? (?:추천합니다|권장합니다|제안합니다)$", " 검토"),
    (r"하는 (?:게|것이) (?:좋겠습니다|낫습니다|좋습니다)$", " 검토"),
    (r"(?:하는 것|할 것|할 예정)(?:입니다|이에요|이야|이다)$",""),
    (r"(?:하면 좋겠습니다|하는 게 좋습니다|하는 게 우선입니다|하는 것이 우선입니다)$",""),
    (r"(?:되었습니다|했습니다|됐습니다|했어|됐어|했어요|됐어요|했고|됐고|했으며|했지만|됐지만)$",""),
    (r"(?:(?:을|를|은|는) )?진행하지 (?:못했|않았)(?:습니다|어요|어)?$", " 미진행"),
    (r"하지 (?:못했|않았)(?:습니다|어요|어)?$", " 안 함"),
    (r"하지 (?:못합|않습)니다$", " 안 됨"),
    (r"(?:할|될|실행할) 필요가 (?:있습니다|있어요|있어)$", " 필요"),
    (r"(?:해야 (?:합니다|해요|해|돼요|돼)|하면 (?:됩니다|돼요|돼))$", ""),
    (r"(?:되어|돼|하고) (?:있습니다|있어요|있어)$", " 중"),
    (r"(?:하였습니다|됩니다|합니다|해요|이에요|예요|입니다|했음|되었음|함)$", ""),
    (r"(?:남아 있습니다|남았습니다|남아 있어요|남아 있어|남았어요|남았어)$", "남음"),
    (r"(?:없습니다|없어요|없어)$", "없음"),
    (r"(?:있습니다|있어요|있어)$", "있음"),
    (r"(?:어렵습니다|어려워요|어려워)$", "어려움"),
    (r"(?:좋겠습니다|좋습니다|좋겠어)$", "권장"),
]


def units(s):
    return sum(2 if unicodedata.east_asian_width(c) in ("W","F") else 1 for c in s)


def normalize(s):
    return " ".join(re.sub(r"[*\x60]", "", LINK.sub(r"\1", s)).split())


def short(s):
    s = LEADING.sub("", s.strip(" •·—:!").rstrip("."))
    s = re.sub(r"^(?:다음에는|다음으로|다음은|다음 단계는|다음 작업은|아직은|아직)\s+", "", s)
    s = re.sub(r"^(?:추가로|새로|이번에|실제로|현재는)\s+", "", s)
    s = re.sub(r"\b(?:작업|조치)까지 ", " ", s)
    for end, repl in ENDINGS:
        value, n = re.subn(end, repl, s)
        if n:
            s = value.strip()
            break
    s = re.sub(r"^(?:다음|우선)\s*[:·-]\s*", "", s)
    s = re.sub(r"^(.{2,12}?)(?:이|가|은|는) (?=필요$|남음$|없음$|있음$|미확인$)",r"\1 ",s)
    s = re.sub(r"(?:은|는|이|가) (?:아직 )?(미확인|미검증|미완료|미해결)$",r" \1",s)
    s = re.sub(r"^(.*?)도 모두 ", r"\1 모두 ", s)
    s = re.sub(r"문제(?:가|는) (모두 )?해결$", r"문제 \1해결", s)
    s = " ".join(s.split()).strip(" ,—").rstrip(".")
    return s + "." if s else ""


def compact(s):
    if units(s) <= 42:
        return s
    # Remove filler, never the subject or the scope of a measurement.
    for verbose, brief in (
        ("저장된 데이터", "저장 데이터"), ("기존 방식과 복원 방식", "기존·복원"),
        ("각각 ", ""), ("지금까지 ", ""), ("이번 작업에서 ", ""),
        ("에 대한 ", " "), ("실제 장비", "실장비"), ("직접 ", ""),
        ("확인할 수 없음", "미확인"), ("확인이 필요", "확인 필요"),
        ("기준으로 ", "기준 "), ("상태에서 ", "상태로 "), ("실행 결과 ", ""),
    ):
        s = s.replace(verbose,brief)
    return s if units(s)<=42 else ""


HEADING = re.compile(r"^(#{1,6})\s+(.+)")
PLAN = re.compile(r"앞으로|다음 단계|다음 작업|후속|우선순위|할 일|예정|추천|제안|시험 계획|검증 계획")
STEP = re.compile(r"^(?:[①-⑳]|\d+[.)]|\d+단계[.·:— -]*)\s*(.+)")


def separate_plan(text):
    """Keep a roadmap's headings, bullets and target tables out of observed results."""
    report, steps, bullets = [], [], []
    depth = None
    for raw in text.splitlines():
        line = normalize(raw)
        h = HEADING.match(line)
        if h:
            if depth and len(h[1]) <= depth:
                depth = None
            if PLAN.search(h[2]) and not re.search("결과|실적|완료", h[2]):
                depth = len(h[1])
        if depth:
            step = STEP.match(h[2] if h else line)
            if step and (not h or len(h[1]) > depth):
                steps.append(step[1])
            elif not h and re.match(r"^[-+] ",line):
                bullets.append(line[2:])
            # Explicit status statements can follow the last checklist.
            if not LABEL.match(line) and not re.search(r"^(?:아직|실제로|현재|이미) .*(?:미적용|않았|완료|남았|실패)", line):
                report.append("")
                continue
        report.append(raw)
    return "\n".join(report), steps or bullets


def fragments(text):
    section = None
    for raw in re.sub(r'(?s)\x60{3}.*?\x60{3}', '', text).splitlines():
        raw = raw.strip()
        if not raw or raw.startswith((">", "![", "http", "\ue200")) or not LINK.sub("",raw).strip(" ·|,"):
            continue
        header = bool(HEADING.match(raw))
        line = normalize(re.sub(r"^(?:#{1,6}\s*|[-+*]\s+|\d+[.)]\s+)+", "", raw))
        if not line or re.search(r"(?:https?://|[A-Z]:[\\/]|/(?:home|var|mnt|etc)/|[\\/]\S+[\\/]\S+)",line):
            continue
        if re.match(r"^(?:\d+안|안\s*\d+|옵션\s*\d+|시안\s*\d+)\s*[·.—:-]",line):
            continue
        # An individual cell like "4단계 순차 진행" describes a workflow,
        # not work completed. Only the header-aware table reader may use it.
        if line.count("|") >= 2:
            continue
        match = LABEL.match(line)
        explicit = None
        if match:
            role = match[1].lower()
            explicit = "next" if role.startswith(("다음","할 일","후속","todo","next")) else (
                "issue" if role.startswith(("이슈","문제","남은","주의","제약","issue")) else "progress")
            line = line[match.end():].strip()
        if header or (explicit and not line):
            section = explicit
            if not section and re.search(r"남은|미해결|해결되지|주의|한계|제약|문제점",line):
                section = "issue"
            if not section and "완료" not in line and re.search("다음|우선순위|할 일|권장|후속",line):
                section = "next"
            if not section and re.search("결과|완료|적용 사항|수정 사항|진행 상황",line):
                section = "progress"
            if not line or (header and not POSITIVE.search(line)):
                continue
        if header and not explicit:
            continue
        for phrase in re.split(r"(?:(?<=[.!?。])|(?<=[했됐]고)|(?<=했으며)|(?<=[했됐]지만))\s+",line):
            if not phrase or phrase.endswith("?") or re.search("새로고침|누르면|죄송|미안|양해|참고로|다시 말씀",phrase):
                continue
            yield phrase,explicit,section,header


def table_progress(response):
    # Only compare counts from the same Markdown table and the same unit.
    for block in re.findall(r"(?m)(?:^[ \t]*\|[^\n]+(?:\n|$)){3,}",response):
        counts = {}
        for raw in block.splitlines():
            cells = [normalize(s) for s in raw.strip().strip("|").split("|")]
            if len(cells)!=2:
                continue
            match = re.fullmatch(r"(\d+)\s*(개|건|항목)?(?:\s*\([^)]*%\))?",cells[1])
            if match:
                counts[cells[0]] = (int(match[1]),match[2] or "")
        total = counts.get("전체") or counts.get("합계") or counts.get("총계")
        done = counts.get("완료")
        active = counts.get("부분 진행") or counts.get("진행 중")
        if not total or not done or total[1]!=done[1] or done[0]>total[0]:
            continue
        unit = total[1] or "건"
        text = f"{total[0]}{unit} 중 {done[0]}{unit} 완료"
        if active and active[1]==total[1] and active[0]+done[0]<=total[0]:
            text += f"·{active[0]}{unit} 진행"
        if units(text)<=37:
            return text+"."


def comparison_sentence(label, left, right, unit):
    """Describe what changed. Keep measurements, denominators and units in the evidence."""
    if "/" in left or "/" in right:
        return ""
    a,b = float(left),float(right)
    if a==b or re.search("미확인|예상|예측|목표|제한|최대 허용",label):
        return ""
    increased = b>a
    if re.search("연속선 길이|용접선 길이|검출 길이",label) and unit in ("mm","cm"):
        if "연속선" in label or "용접선" in label:
            return "새 방식으로 선을 더 길게 찾음." if increased else "새 방식으로 찾은 선이 더 짧아짐."
        return "더 긴 구간을 검출함." if increased else "검출한 구간이 더 짧아짐."
    if re.search("처리 시간|응답 시간|실행 시간|대기 시간|로딩 시간",label) and unit in ("ms","s","초","분"):
        metric = re.search(r"(처리|응답|실행|대기|로딩) 시간",label)[0]
        return metric+"이 "+("늘어남." if increased else "줄어듦.")
    if re.search("오차|오검출|누락|실패|불량",label) and units(label)<=20:
        return label+(" 증가." if increased else " 감소.")
    if re.search(r"(?:너비|폭|높이|간격)$",label) and unit=="px":
        subject=re.sub(r"\s*(너비|폭|높이|간격)$","",label)
        if not subject:
            return ""
        noun = "높이" if label.endswith("높이") else "간격" if label.endswith("간격") else "폭"
        return f"{subject} {noun}" + ("을 " if noun!="높이" else "를 ") + ("늘림." if increased else "줄임.")
    return ""


def comparison(response):
    """Compare measurements only when both columns provide the same unit."""
    for block in re.finditer(r"(?m)(?:^[ \t]*\|[^\n]+(?:\n|$)){3,}", response):
        rows = [[normalize(cell) for cell in line.strip().strip("|").split("|")]
                for line in block[0].splitlines()]
        if len(rows[0])!=3:
            continue
        metric, before, after = rows[0]
        if not re.search("기존|수정 전|변경 전|적용 전|이전|^전$|^현재$",before) or not re.search(
                "복원|수정|변경|적용|현재|개선|이후|^후$",after):
            continue
        context = response[max(0,block.start()-130):block.start()].strip().split("\n")[-1]
        prefix = ""
        if "시뮬레이션" in context:
            prefix = "모의 시험에서 "
        elif re.search("재생|저장",context):
            prefix = "저장 자료에서 "
        elif "오프라인" in context:
            prefix = "오프라인 시험에서 "
        hypothetical = bool(re.search("가정|예상|추정|예측|목표", after))
        for cells in rows[2:]:
            if len(cells)!=3 or cells[1]==cells[2]:
                continue
            label,left,right=cells
            nums=[re.fullmatch(r"([-+]?\d+(?:\.\d+)?(?:/\d+)?)\s*(mm|ms|px|cm|초|분|회|건|%|개|MB|GB|s|°)?",v) for v in (left,right)]
            if not all(nums) or nums[0][2]!=nums[1][2] or not re.search("[가-힣a-zA-Z]",label):
                continue
            unit = nums[0][2] or ""
            detail = f"{context} {metric} · {label} · {before} {left} → {after} {right}"
            if hypothetical:
                # A projected change is never a measured improvement.
                if unit and re.search("편차|오차|길이|시간|성공률|실패율", metric+label):
                    subject = label if re.search("편차|오차|길이|시간|률",label) else label+" "+metric
                    scope = "보정 가정" if "보정" in after and "가정" in after else after
                    line = f"{subject} {nums[0][1]}→{nums[1][1]}{unit}({scope})."
                    if units(line)<=42:
                        yield "progress",line,detail
                continue
            line = comparison_sentence(label,nums[0][1],nums[1][1],unit)
            if not line and unit=="%" and re.search("성공률|실패율|발생률|정확도|검출률",label):
                line = f"{label} {left}→{right}."
            if not line:
                continue
            line = prefix+line
            if units(line)<=44:
                yield "progress",line,detail


def draft_review(response):
    """Separate produced alternatives, evidence about the current UI, and a proposed choice."""
    text=normalize(response)
    drafts = re.search(r"(\d+)(?:가지|종|개)\s*(?:화면 |디자인 )?시안.{0,12}?(?:만들었|작성했|제작했|준비했)",text)
    if not drafts:
        return
    proof = re.search("브라우저에서.{0,30}확인",text)
    line = f"시안 {drafts[1]}개를 만들고 브라우저에서 확인함." if proof else f"시안 {drafts[1]}개를 만듦."
    yield "progress",line,drafts[0]+(" · "+proof[0] if proof else "")
    screen = re.search(r"([\d,]+)\s*px\s*화면에서[^.]{0,80}?(3D|편집|미리보기) 영역이[^.]{0,18}?(\d+(?:\.\d+)?)%",text)
    if screen:
        yield "issue",f"{screen[1]}px 화면에서 {screen[2]} 영역 {screen[3]}%.",screen[0]
    choice = re.search(r"(\d+)안(?:을|를)\s*기본[^.]{0,120}?(?:추천|제안|권장)",text)
    if choice:
        extras=re.findall(r"\d+안의 ([가-힣A-Za-z0-9 ]{2,14}?) 기능",choice[0])
        line = f"{choice[1]}안에 {'·'.join(extras)} 결합 검토." if extras else f"{choice[1]}안을 기본 시안으로 검토."
        if units(line)<=42:
            yield "next",line,choice[0]


def git_report(report):
    """Keep committed, published and remaining work distinct, including the units."""
    text = normalize(report)
    done = re.search(r"(\d+)개\s*커밋(?:을|을 추가로)?\s*(?:완료했|만들었|생성했|했습니다)",text)
    if not done:
        return
    branch = re.search(r"([\w./-]+) 브랜치에",text[:done.start()])
    total = re.search(r"총 (\d+)개 커밋(?:입니다|이에요| 완료)",text)
    local = re.search(r"(?:push|푸시)(?:는|를)? (?:하지 않았|안 했|못했|보류)",text,re.I)
    line = f"{done[1]}건 커밋"
    if total and int(total[1]) >= int(done[1]):
        line += f"(누적 {total[1]}건)"
    if local:
        line += ". 푸시 전"
    if branch and units(branch[1]+" "+line+".") <= 42:
        line = branch[1]+" "+line
    detail = text[:done.start()]+done[1]+"개 커밋 완료"
    if total:
        detail += " · "+total[1]+"개 누적"
    if local:
        detail += " · 푸시 전"
    yield "progress",line+".",detail
    for block in re.finditer(r"(?m)^.*남은 미커밋.*\n(?:[ \t]*\n)*((?:^[ \t]*\|[^\n]+(?:\n|$)){3,})",report):
        rows = [[normalize(v) for v in raw.strip().strip("|").split("|")]
                for raw in block[1].splitlines()]
        titles, totals = rows[0], rows[-1]
        if not titles or titles[-1] not in ("합계","파일 수") or "합계" not in totals[:-1]:
            continue
        n = re.fullmatch(r"(\d[\d,]*)개", totals[-1])
        if not n or any(len(r)!=len(titles) or not re.fullmatch(r"\d[\d,]*개",r[-1]) for r in rows[2:-1]):
            continue
        count = sum(int(r[-1][:-1].replace(",","")) for r in rows[2:-1])
        if count and count==int(n[1].replace(",","")):
            yield "issue", f"아직 커밋하지 않은 파일 {n[1]}개.", normalize(block[0])
    plan = re.search(r"남은 (?:작업|변경)(?:은|을)?\s*(\d+)개 커밋으로 (?:정리|분리|나눌)",text)
    if plan:
        yield "next", f"남은 변경을 커밋 {plan[1]}개로 분리 검토.", plan[0]


CHANGE = re.compile(r" (추가|이동|변경|분리|통합|제거|복원|수정|개선|배치|표시|구분|삭제|적용|구현|교체|확대|축소|정리|도입)"
                    r"(하고|했습니다|합니다|했어요|했어|했으며|했고|했지만|함)?$")


def change_summary(report):
    """Find the object and outcome inside change bullets, before applying the width limit."""
    for raw in report.splitlines():
        if not re.match(r"^\s*(?:[-*+]|\d+[.)])\s+",raw):
            continue
        line=normalize(re.sub(r"^\s*(?:[-*+]|\d+[.)])\s+","",raw)).split(". ",1)[0].rstrip(".")
        if re.search(r"예정|제안|추천|가정|예시|해야|필요|미적용|않았|없으면|할 수 있|방법|://",line):
            continue
        # Stop at a completed change even when another clause follows it.
        clause=re.split(r"(?<=하고) |(?<=했고) |(?<=했으며) |(?<=했지만) ",line,1)[0]
        clause=re.sub(r"^([^—]{2,14}) — ",r"\1 ",clause)
        if not CHANGE.search(clause):
            continue
        clause=CHANGE.sub(r" \1",clause)
        clause=clause.replace("독립된 토글로 변경","별도 스위치로 분리")
        clause=re.sub(r"^(.+) 그룹[을를] 선택한 (.+?) 이름 바로 아래에 표시",r"\2 이름 아래 \1 표시",clause)
        clause=re.sub(r"^(.+) 그룹[은는] (.+?) 탭에서만 표시",r"\2 탭에서만 \1 표시",clause)
        clause=re.sub(r"^(.+?) 기존 (.+?) 형태를 복원",r"\1 기존 \2 복원",clause)
        brief=compact(clause+".")
        if brief and units(brief)>=14:
            yield "progress",brief,line


def report_facts(report, steps):
    text=normalize(report)
    yield from git_report(report)
    # A longer response may have a generic opening and a much more specific changelog.
    yield from change_summary(report)
    candidate = re.search(r"([가-힣]+ 후보) (\d+)건(?:에서| 중) (\d+)건[은이가] (.{1,12}?)(?: 평면)?보다 (낮|높)게 추정",text)
    if candidate and 0 < int(candidate[3]) <= int(candidate[2]):
        subject,total,part,ref,direction=candidate.groups()
        yield "issue", f"후보 {total}건 중 {part}건을 {ref}보다 {direction}게 추정.", candidate[0]
        yield "issue", f"{subject} {part}/{total}건이 {ref}보다 {direction}게 추정됨.", candidate[0]
    tests = re.search(r"((?:자동 |단위 |통합 |UI )?(?:시험|테스트))(?:은|는)? ((?:변경|수정) 전후 (?:동일하게 |모두 )?)?(\d[\d,]*)(건|개) 중 (\d[\d,]*)\4 통과",text)
    if tests:
        name,same,n,unit,p=tests.groups()
        total,passed = int(n.replace(",","")),int(p.replace(",",""))
        if 0<=passed<=total and total>0:
            if passed<total:
                prefix="변경 전후 " if same else ""
                yield "issue", f"{prefix}{name} {n}{unit} 중 {total-passed}{unit} 미통과.",tests[0]
            else:
                yield "passed",f"{name} {n}{unit} 모두 통과.",tests[0]
            yield "progress",f"{name} {n}{unit} 중 {p}{unit} 통과.", tests[0]
    for i,step in enumerate(steps):
        step=step.rstrip(".")
        if re.search(r"(구현|적용|검증|측정|수정|변경|테스트|비교|점검|보정|재시험|추가|분리|배포)$",step):
            if i+1<len(steps) and re.search(r"(시험|검증|측정|테스트)$",steps[i+1]):
                yield "next",f"{step} 후 {steps[i+1]}.", " → ".join(steps[i:i+2])
            yield "next",step+".",step
            break


def verification_stage(report):
    """An explicit deployment boundary matters more than a hypothetical metric."""
    match = re.search(
        r"(?m)(?:^|[.!?]\s+)(?:아직 |현재 )?([가-힣A-Za-z0-9· ]{2,14}?)[은는] "
        r"(오프라인|시뮬레이션|모의|저장 자료) (검증|시험|테스트)(?: 상태이고|만 진행했고|만 했고|까지 마쳤고),? "
        r"(?:실제 |운영 )?(앱|장비|서버|서비스|현장)(?:에는|에) (적용|배포|반영)하지 않았[^.\n]*",
        "\n".join(normalize(line) for line in report.splitlines()))
    if not match:
        return None
    subject,scope,action,target,verb=match.groups()
    text=compact(f"{subject} {scope} {action}. {target} 미{verb}.")
    return (text,match[0].strip(". ")) if text else None


def incidental(line, focus):
    # Don't let access instructions displace the work done on the machine.
    if re.search(r"비밀번호|자격 증명|인증 토큰|다시 묻지|저한테|알려주세요|눌러주세요",line):
        return True
    if re.search(r"SSH|로그인|접속 완료|연결 완료|접속 성공",line,re.I) and not re.search(
            r"ssh|로그인|연결|접속|장비 이식|환경 이식",focus,re.I):
        return True
    if re.search(r"(?:신규|추가) 실패.{0,5}(?:없|0건)|변경 안 함|수행 안 함|실행 안 함|변경하지 않음",line):
        return True
    if re.search(r"다음처럼|처음 사용하는|자에게 추천|편리합니다|이 부분부터|하면 좋을|별도 개발 필요|연결되면|로그인하세요|변경할 수 있",line):
        return True
    if re.search(r"몇 가지|어느 정도|그 이후|다음과 같|다음 조합|그 부분|이 부분|그다음|해보면|(?:실패|성공)하면|다시 접속해서 확인|잘못 이해|잘못 해석|잘못 설명",line):
        return True
    return bool(re.fullmatch(
        r"(?:\S+ ){0,2}(?:실장비 )?(?:장비|앱|서버|화면|코드)(?:에|에서) (?:수정(?:사항)?[을를]? |변경 사항[을를]? )?"
        r"(?:적용|반영|수정)(?:하고 재시작까지)?(?: 완료)?\.",line))


def extract(response, spec=None):
    """Select independent statements by meaning and label, never by byte prefix."""
    best = {}
    focus = " ".join([(spec or {}).get("name",""),*(spec or {}).get("terms",[])])
    anchors = set(re.findall(r"[가-힣A-Za-z0-9]{2,}",focus.casefold())) - {"설정","진행","확인","작업","검토"}
    response = re.sub(r"(?s)\x60{3}.*?\x60{3}", "", response)
    report,steps = separate_plan(response)
    counts = table_progress(report)
    stage=verification_stage(report)
    comparisons=list(comparison(report))
    if stage:
        summary,proof=stage
        projection=next((d for _,_,d in comparisons if "가정" in d),"")
        best["progress"]=(80,summary,proof+(" · "+projection if projection else ""))
    for source in (comparisons, draft_review(response), report_facts(report,steps)):
        for key,line,detail in source:
            if units(line)<=44 and key not in best and not incidental(line,focus):
                best[key]=(80,line,detail)
    for i,(phrase,explicit,section,header) in enumerate(fragments(report)):
        if re.search(r"(?:률|율|편차|정확도|관련 사항|검증 결과|시험 결과|반영 기록|테스트 결과|검증 화면)[.]?$",phrase) and not re.search(r"\d+[%회건개]",phrase):
            continue
        if not explicit and re.search(r"제외했|그대로 유지|변경하지 않|실행하지 않|수행하지 않|접속해서 확인|(?:커밋|push|푸시)(?:은|는|을|를)? 하지 않",phrase,re.I):
            continue
        cleared = CLEAR.search(phrase) and not re.search(r"못|아직|잔여|남아|필요|않|미해결|기존.*실패",phrase)
        neg = NEGATIVE.search(phrase) and not cleared
        action = ACTION.search(phrase)
        if re.search(r"(?:다음 할 일|후속 작업|추가 작업).{0,6}없",phrase):
            role = "next"
        elif re.search(r"(?:문제|이슈|오류|장애)(?:는|가|이|도)? (?:모두 |전부 )?(?:없|해결|해소)",phrase) and cleared:
            role = "issue"
        elif explicit:
            role = explicit
        elif neg and not action:
            role = "issue"
        elif action:
            role = "next"
        elif cleared:
            role = "issue" if re.search(r"없|0건",phrase) else "progress"
        elif section and (section != "issue" or re.search(r"문제|미커밋|남음|제약|어렵|낮음|높음",phrase)):
            role = section
        elif POSITIVE.search(phrase):
            role = "progress"
        else:
            continue
        full = short(phrase)
        line = compact(full)
        if incidental(line,focus):
            continue
        if role=="next" and not explicit and not re.search(
                r"비교|대조|측정|계측|검증|선택|확인|재현|시험|적용|검토|테스트|구현|추가|수정|변경|분리|조정|설치|배포|복구|실행|교체|재시도|해결|보정|제거|점검|없",line):
            continue
        if role=="issue" and not explicit and re.fullmatch(r"(?:기존 )?실패 \d+[개건](?:은|는)? (?:변경 전과 )?동일\.",line):
            continue
        if role=="progress" and not explicit and not cleared and not re.search(
                r"함$|함\.|했|됐|되었|만들었|졌|늘어|줄어|해결|수정|통과|설치|반영|완료|구현|배포|확인|성공|제거|복구|검증|적용|도입|저장|전환|생성|끝냈",phrase):
            continue
        if not line or (not explicit and not cleared and (units(line)<8 or re.search(r"이렇게|다음처럼|다음 세 가지|그 방식|두 가지 모두|말씀|해 봤어|맞다고 봐|확인할 수 있",line) or re.fullmatch(
                r"(?:작업 |수정 |설치 |적용 |반영 |확인 |검증 )?(?:완료|확인|통과|정상|적용|반영|진행|해결)\.",line))):
            continue
        score = (110 if explicit else 0) + (12 if section==role else 0) + (7 if line==full else -5)
        score += 9*min(3,sum(term in line.casefold() for term in anchors))
        score += 6 if re.search(r"\d",line) else 0
        if role=="progress" and re.search("수정|이식|반영|적용|구현|제작|확정|오류 해결|배포|복구",line):
            score += 12
        if role=="next" and re.search("비교|대조|측정|계측|검증|선택|확인|재현|재시험|적용|검토",line):
            score += 10
        if action and role=="next":
            score += 16
        if cleared and role=="progress":
            score += 8
        score += 6 if re.search(r"완료|반영|배포|수정|통과|실패|미확인|필요|우선",line) else 0
        if role=="issue" and re.search(r"미확인|미검증|미해결|실패|오검출",line):
            score += 12
        score -= min(i*.25,6) + 7*header
        if role not in best or score>best[role][0]:
            best[role] = (score,line,phrase)
    result = {k:{"text":v[1],"detail":v[2]} for k,v in best.items()}
    passed = result.pop("passed",None)
    if passed and "progress" in result:
        # Bind the result to its test suite and sample size, even when the
        # visible line describes the feature that changed.
        result["progress"]["passed"]=passed["text"].removesuffix(" 모두 통과.")
        if passed["detail"]!=result["progress"]["detail"]:
            result["progress"]["detail"]+=" · "+passed["detail"]
    if "next" not in result and not steps:
        # Only propose a follow-up when this reply identifies a gap in test coverage.
        mock = re.search(r"(?:^|[.,] )([가-힣A-Za-z0-9· ]{2,13}?)(?:은|는|을|를) 모의 데이터로(?:만)? (?:확인|검증|시험)했", normalize(report))
        if mock and not re.search(r"실제 데이터로|실데이터로|실측 데이터로|재검증 불필요",report):
            proof=mock[0].lstrip("., ")+"음"
            if not re.search(r"(?:시험|테스트) 결과.{0,10}동일",report):
                result.setdefault("issue",{"text":f"{mock[1]} 검증에 모의 데이터 사용.","detail":proof})
            text=compact(f"실제 데이터로 {mock[1]} 재검증 제안.")
            if text:
                result["next"]={"text":text,"detail":"모의 시험 범위에서 도출한 제안 · "+proof,"suggestion":True}
    if counts and "progress" in result:
        result["progress"]["detail"] += " · "+counts
    return result


def classify(thread, title, preview, definitions):
    for spec in definitions:
        if thread in spec.get("threads", []):
            return spec
    def relevance(spec):
        return sum(4 if term.casefold() in title.casefold() else int(term.casefold() in preview.casefold())
                   for term in spec.get("terms",[]) if term)
    top = max(definitions, key=relevance, default=None)
    if top and relevance(top)>=2:
        return top
    label = normalize(title) or "제목 없는 작업"
    key = label.casefold() if label.casefold() not in ("codex","제목 없는 작업","새 대화") else thread
    label = re.sub(r"^확인\s+(.+?)의 Git 상태$", r"\1 · Git 상태", label, flags=re.I)
    return {"id":"thread:"+key, "name":label}


def update_lines(fields, update, thread, turn, at):
    # Keep an open question or next step across replies about other details.
    progress = update.get("progress",{}).get("text","")
    for key in ("issue","next"):
        if key in update or key not in fields or not progress:
            continue
        prior = fields[key]["text"]
        if key=="issue" and "미통과" in prior:
            suite=prior.removeprefix("변경 전후 ").split(" 중 ",1)[0]
            if update["progress"].get("passed")==suite:
                fields.pop(key)
            continue
        if fields[key].get("suggestion"):
            fields.pop(key)
            continue
        terms = set(re.findall(r"[가-힣A-Za-z0-9]{2,}",prior)) - {
            "필요","진행","추가","예정","실패","확인","완료","남음","미확인","미검증","기존","미시험"}
        if not terms:
            continue
        matched = sum(word in progress for word in terms)
        done = re.search(r"완료|통과|성공|해결|수정|정상|복구|배포|적용|검증|비교|확인|측정",progress)
        if done and (matched==len(terms) or (matched>=2 and matched*2>=len(terms))):
            fields.pop(key)
    for key,value in update.items():
        fields[key] = dict(value,at=at,thread=thread,turn=turn)


def topic_rows(db, request, index_only=False):
    field = {"project":"project","space":"space_id"}.get(request.get("scope"))
    key = request.get("key")
    if not field or not key:
        return []
    config = json.loads(CATALOG.read_text(encoding="utf-8-sig")) if CATALOG.is_file() else {}
    specs = config.get(key, [])
    rows = db.execute(f"""SELECT rowid,thread,turn,completed,title,preview FROM answers
                          WHERE {field}=? ORDER BY completed,rowid""",(key,))
    topics, mapping, pending = {}, {}, {}
    for row_id, thread, turn, at, title, preview in rows:
        if thread not in mapping:
            mapping[thread] = classify(thread,title,preview,specs)
        spec = mapping[thread]
        item = topics.setdefault(spec["id"],dict(id=spec["id"],name=spec["name"],threads=[],count=0,lines={}))
        if thread not in item["threads"]:
            item["threads"].append(thread)
        item["at"] = at
        item["count"] += 1
        item["last"] = turn
        if index_only:
            continue
        # Distinct threads are in first-seen order. Resume the latest actual
        # reply even when an earlier answer supplied the visible summary.
        item["latest"] = {"thread":thread, "turn":turn}
        # A reviewed note belongs to one specific answer. Any later replies
        # update that topic normally. No baseline applies to a different archive.
        note = spec.get("checkpoints",{}).get(turn)
        events = pending.setdefault(spec["id"],[])
        if note and all(k in note for k in KEYS):
            events.clear()
        events.append((row_id,thread,turn,at,note))
    for key,events in pending.items():
        fields = topics[key]["lines"]
        for row_id,thread,turn,at,note in events:
            if note:
                # A reviewed follow-up can change just one line. Retain the
                # source and timestamp of any still-open question or decision.
                for k in KEYS:
                    if k not in note:
                        continue
                    if not note[k]:
                        fields.pop(k,None)
                        continue
                    fields[k] = dict(text=note[k],detail=note.get("source",{}).get(k,note[k]),
                                     at=at,thread=thread,turn=turn)
                continue
            answer = db.execute("SELECT response FROM answers WHERE rowid=? AND turn=? AND thread=?",
                                (row_id,turn,thread)).fetchone()
            if answer:
                update = extract(answer[0],mapping[thread])
                if "progress" in fields and "progress" in update and re.fullmatch(r"\d+(개|건) 중 .+",update["progress"]["text"]):
                    update.pop("progress")
                update_lines(fields,update,thread,turn,at)
        if topics[key]["lines"]:
            topics[key]["at"] = max(value["at"] for value in topics[key]["lines"].values())
    return sorted(topics.values(), key=lambda t:t["at"], reverse=True)


if __name__ == "__main__":
    db_path = (DATA/"night-desk-recap.sqlite3").as_uri()+"?mode=ro"
    with closing(sqlite3.connect(db_path,uri=True,timeout=2)) as db:
        print(json.dumps(topic_rows(db,json.loads(sys.argv[1]))))
