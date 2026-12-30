"""Run with python -B tests/night_desk_recap.py. Uses an in-memory archive."""
import json
import importlib
import sqlite3
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mods/night-desk-activity"))
import recap_store as archive
import recap_topics as recap
children = importlib.import_module("codex-children")


def check_resume():
    original_db, original_catalog = archive.DB, recap.CATALOG
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp).resolve()
        archive.DB, recap.CATALOG = home/"archive.db", home/"topics.json"
        a, b = ("abcd1234-1234-1234-1234-123456789ab"+s for s in "cd")
        recap.CATALOG.write_text(json.dumps({"p":[{"id":"group","name":"Group","threads":[a,b]}]}))
        scope = {"scope":"project","key":"p"}
        db = sqlite3.connect(archive.DB)
        archive.initialize(db)
        for seq,thread in enumerate((a,b,a)):
            db.execute("INSERT INTO answers VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (thread,str(seq),10,"s1","space","p","old","old","title","preview","text"))
        db.commit()
        item, = recap.topic_rows(db,scope)
        db.close()
        assert item["latest"]=={"thread":a,"turn":"2"} and item["threads"]==[a,b]
        state=sqlite3.connect(home/"state_5.sqlite")
        state.execute("CREATE TABLE threads (id,cwd,name,title,archived,thread_source)")
        state.executemany("INSERT INTO threads VALUES(?,?,?,?,0,'user')",[
            (a,str(home),"Test","Test"),(b,str(home),"Other","Other")])
        state.commit()
        source = dict(scope,**item["latest"])
        target = {"address":"t2","title":"⠋ Test | work","cwd":str(home)}
        def resolve(**extra):
            return children.recap_resume(home,{**source,**extra})
        assert resolve(targets=[target])=={"thread":a,"address":"t2"}
        assert resolve(targets=[dict(target,title="Other")])=={"thread":a,"folder":home.as_posix(),"space":"s1"}
        assert resolve(targets=[dict(target,address="remote/t2")])["space"]=="s1"
        assert resolve(thread=b,turn="1")["thread"]==b
        assert resolve(key="other")["error"]=="missing"
        assert resolve(thread="--last")["error"]=="missing"
        assert resolve(turn="1")["error"]=="missing"
        state.execute("UPDATE threads SET title='Test'")
        state.commit()
        assert resolve(targets=[target])["error"]=="ambiguous"
        state.execute("UPDATE threads SET archived=1 WHERE id=?",(a,))
        state.commit()
        assert resolve()["error"]=="archived"
        state.close()
        archive.DB, recap.CATALOG = original_db, original_catalog


def check_reports():
    vague = """작업 앱에 수정 반영했습니다.
기존 실패 3건은 동일합니다.
몇 가지 보완을 추천합니다.
- 검출 성공률
- 헛후보 발생률
파이프는 그 이후로 두자."""
    assert not recap.extract(vague)
    plan = """저장 자료 8회를 다시 계산했습니다.
| 반복 편차 | 현재 | 보정 적용 가정 |
|---|---|---|
| 왼쪽 | 2.5mm | 0.6mm |
후보 중 위치 보정 후보 17건에서 3건은 기준면보다 높게 추정됐습니다.
## 앞으로 할 일
### ① 보정 규칙 구현
- 보정 결과 비교 기능 추가
### ② 재배치 시험
### ③ 결과 정리
- 검출 성공률
- 오류 발생률
| 시험 | 기존 | 수정 후 |
|---|---|---|
| 처리 시간 | 12ms | 9ms |"""
    facts = recap.extract(plan)
    assert "2.5→0.6mm" in facts["progress"]["text"] and "가정" in facts["progress"]["text"]
    assert "8회" in facts["progress"]["detail"]
    staged = recap.extract(plan+"\n아직 길이 보정은 오프라인 검증 상태이고, 실제 앱에는 적용하지 않았습니다.")
    assert "앱 미적용" in staged["progress"]["text"] and "2.5mm" in staged["progress"]["detail"]
    assert "17건 중 3건" in facts["issue"]["text"] and "높게" in facts["issue"]["text"]
    assert facts["next"]["text"]=="보정 규칙 구현 후 재배치 시험."
    assert "progress" not in recap.extract(plan[plan.index("## 앞으로"):])
    assert "progress" not in recap.extract("## 검증 계획\n- 기존 오류 10건 수정\n- 테스트 10개 중 10개 통과")
    assert "progress" not in recap.extract("진행: 검출 성공률.")
    assert "issue" not in recap.extract("### 남은 작업\n배포용 파일 100개는 별도로 제외했습니다.")

    changes = """앱에 수정 반영했습니다.
### 주요 변경 사항
- **알림**을 독립된 토글로 변경했습니다. 편집 중에도 사용할 수 있습니다.
자동 시험은 변경 전후 동일하게 80건 중 78건 통과했습니다. 전송은 모의 데이터로 확인했습니다."""
    facts = recap.extract(changes)
    assert "알림" in facts["progress"]["text"] and "스위치" in facts["progress"]["text"]
    assert "80건 중 2건" in facts["issue"]["text"]
    assert "전송" in facts["next"]["text"] and facts["next"]["suggestion"]
    assert recap.extract(changes+"\n다음: 전송 로그 확인.")["next"]["text"]=="전송 로그 확인."
    recap.update_lines(facts, recap.extract("진행: 전송 화면 수정."), "a","b",2)
    assert "next" not in facts
    recap.update_lines(facts, recap.extract("단위 시험 80건 중 80건 통과."), "a","c",3)
    assert "issue" in facts
    recap.update_lines(facts, recap.extract("자동 시험 80건 중 80건 통과."), "a","d",4)
    assert "issue" not in facts
    assert "issue" not in recap.extract(changes.replace("78건","80건").split(" 전송은")[0])
    correction = recap.extract("제가 설명을 잘못 이해했습니다.\n- **알림 그룹**은 ‘상태’ 탭에서만 표시합니다.")
    assert "issue" not in correction and "상태" in correction["progress"]["text"]

    commits = """개발 장비 feature-2 브랜치에 2개 커밋 완료했습니다. Push는 하지 않았습니다.
이전 변경까지 총 5개 커밋입니다.
### 남은 미커밋
| 작업 | 수정 | 신규 | 합계 |
|---|---|---|---|
| 저장 | 4 | 1 | 5개 |
| 설정 | 2 | 1 | 3개 |
| 합계 | 6 | 2 | 8개 |
따라서 남은 작업은 2개 커밋으로 정리할 수 있습니다.
배포본은 별도로 제외했습니다.
### 검증 결과
- 테스트 500개 중 499개 통과"""
    git = recap.extract(commits)
    assert all(s in git["progress"]["text"] for s in ("feature-2","2건","5건","푸시 전"))
    assert "8개" in git["issue"]["text"] and "2개" in git["next"]["text"]
    assert "8개" not in recap.extract(commits.replace("5개 |","4개 |"))["issue"]["text"]
    assert "푸시 전" not in recap.extract(commits.replace("하지 않았습니다","완료했습니다"))["progress"]["text"]


def check():
    check_resume()
    check_reports()
    report = """| 상태 | 개수 |
|---|---|
| 완료 | 2개 |
| 전체 | 20개 |

저장된 점군 24건을 재생했습니다.
| 지표 | 기존 | 변경 후 |
|---|---|---|
| 검출 길이 | 50 mm | 81 mm |

실물 위치 오차는 아직 미확인입니다.
다음에는 같은 시편에서 위치 오차를 비교해야 합니다."""
    facts = recap.extract(report)
    assert facts["progress"]["text"] == "저장 자료에서 더 긴 구간을 검출함."
    assert all(s in facts["progress"]["detail"] for s in ("24건","50 mm","81 mm","20개"))
    assert "미확인" in facts["issue"]["text"]
    assert "위치 오차" in facts["next"]["text"]
    assert not list(recap.comparison(report.replace("81 mm", "81 ms")))
    assert not recap.compact("이것은 원래 주체를 자르면 완전히 다른 작업으로 오해하는 길고 모호한 문장입니다.")

    draft = """화면용 3가지 시안을 만들었습니다.
1안 · 목록형
2안 · 편집형
3안 · 비교형
2안을 기본으로 채택하고 3안의 비교 기능을 결합하는 방향을 추천합니다.
운영 앱 변경이나 로봇 동작은 수행하지 않았습니다."""
    view = recap.extract(draft)
    assert "시안 3개를 만듦" in view["progress"]["text"]
    assert "2안" in view["next"]["text"] and "결합 검토" in view["next"]["text"]
    assert "issue" not in view
    with tempfile.TemporaryDirectory() as temp:
        recap.CATALOG = Path(temp)/"topics.json"
        recap.CATALOG.write_text(json.dumps({"p":[{"id":"x","name":"화면 설계","threads":["a"]}]}))
        db = sqlite3.connect(":memory:")
        archive.initialize(db)
        target = {"scope":"project","key":"p"}
        def put(seq,text,project="p"):
            db.execute("INSERT INTO answers VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                ("a",str(seq),seq,"one","one",project,"t1","dir","화면 설계",archive.excerpt(text),text))
        put(1,draft)
        put(2,"장비에 직접 SSH 접속 완료\n| 구분 | 현재 | 1안 |\n|---|---|---|\n| 작업 흐름 | 4단계 순차 진행 | 동일 |")
        put(3,"진행: 다른 프로젝트 코드 수정.","other")
        item, = recap.topic_rows(db,target)
        assert item["at"] == 1 and item["count"] == 2
        assert item["lines"]["progress"]["text"] == view["progress"]["text"]
        put(4,"시안 3개 모두 브라우저 표시 확인.")
        item, = recap.topic_rows(db,target)
        assert item["at"] == 4 and "브라우저" in item["lines"]["progress"]["text"]
        assert item["lines"]["next"]["at"] == 1
        spec = json.loads(recap.CATALOG.read_text())
        spec["p"][0]["checkpoints"] = {"4":{"progress":"시안 3종 저장."}}
        recap.CATALOG.write_text(json.dumps(spec))
        item, = recap.topic_rows(db,target)
        assert item["lines"]["progress"]["text"] == "시안 3종 저장."
        assert item["lines"]["next"]["at"] == 1
        put(5, "진행: 저장 버튼을 상단으로 이동.\n문제: 좌우 여백 부족.\n다음: 버튼 간격 조정.")
        put(6, "앱에 수정 반영했습니다.\n- 검출 성공률\n- 헛후보 발생률\n몇 가지 보완을 추천합니다.")
        item, = recap.topic_rows(db,target)
        assert item["at"]==5 and all(field["at"]==5 for field in item["lines"].values())
        put(7, "진행: 버튼 간격 조정 완료.")
        item, = recap.topic_rows(db,target)
        assert item["at"]==7 and "next" not in item["lines"]
        db.close()
    print("Night Desk recap checks passed")


if __name__ == "__main__":
    check()
