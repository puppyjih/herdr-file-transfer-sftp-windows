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
NEGATIVE = re.compile(r"미확인|미해결|미검증|미시험|미완료|미지원|불가|불안정|부족|실패|오검출|누락|"
                      r"오류|에러|시간 초과|아직|막혀|막힘|남아|남았|않았|못했|불일치|우려|안 됨|안 되|한계|미적용|위험|"
                      r"미검출|지연|실행 불|발생|중단|보류|재발|미완|미동작|잘못|불량|끊김|문제가|안 됩니다|되지 않")
POSITIVE = re.compile(r"완료|통과|성공|반영|적용|배포|설치|구현|수정|추가|개선|검증|확인|재현|"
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
    (r"(?:되었습니다|했습니다|됐습니다|했어|됐어|했어요|됐어요)$",""),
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


def fragments(text):
    section = None
    for raw in re.sub(r'(?s)\x60{3}.*?\x60{3}', '', text).splitlines():
        raw = raw.strip()
        if not raw or raw.startswith((">", "![", "http", "\ue200")) or LINK.fullmatch(raw):
            continue
        header = raw.startswith("#")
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
        for phrase in re.split(r"(?<=[.!?。])\s+|(?:했지만|됐지만|했고|했으며|됐고|되었고)\s+",line):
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
        _, before, after = rows[0]
        if not re.search("기존|수정 전|변경 전|적용 전|이전|^전$",before) or not re.search(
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
        for cells in rows[2:]:
            if len(cells)!=3 or cells[1]==cells[2]:
                continue
            label,left,right=cells
            nums=[re.fullmatch(r"([-+]?\d+(?:\.\d+)?(?:/\d+)?)\s*(mm|ms|px|cm|초|분|회|건|%|개|MB|GB|s|°)?",v) for v in (left,right)]
            if not all(nums) or nums[0][2]!=nums[1][2] or not re.search("[가-힣a-zA-Z]",label):
                continue
            unit = nums[0][2] or ""
            line = comparison_sentence(label,nums[0][1],nums[1][1],unit)
            if not line:
                continue
            line = prefix+line
            if units(line)<=44:
                yield "progress",line,f"{context} {label} · {before} {left} → {after} {right}"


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
    return bool(re.fullmatch(r"(?:(?:WELD|Weld|ONE) )?(?:장비|앱|서버)(?:에|에서) (?:적용|반영)(?:하고 재시작까지)?(?: 완료)?\.",line))


def extract(response, spec=None):
    """Select independent statements by meaning and label, never by byte prefix."""
    best = {}
    focus = " ".join([(spec or {}).get("name",""),*(spec or {}).get("terms",[])])
    anchors = set(re.findall(r"[가-힣A-Za-z0-9]{2,}",focus.casefold())) - {"설정","진행","확인","작업","검토"}
    counts = table_progress(response)
    for key,line,detail in list(comparison(response))+list(draft_review(response)):
        if best.get(key,(0,))[0]<80:
            best[key]=(80,line,detail)
    for i,(phrase,explicit,section,header) in enumerate(fragments(response)):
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
        elif section:
            role = section
        elif POSITIVE.search(phrase):
            role = "progress"
        else:
            continue
        full = short(phrase)
        line = compact(full)
        if not explicit and incidental(line,focus):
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
    return {"id":"thread:"+key, "name":label}


def update_lines(fields, update, thread, turn, at):
    # Keep an open question or next step across replies about other details.
    progress = update.get("progress",{}).get("text","")
    for key in ("issue","next"):
        if key in update or key not in fields or not progress:
            continue
        prior = fields[key]["text"]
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
