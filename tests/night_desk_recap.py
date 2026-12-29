"""Run with python -B tests/night_desk_recap.py. Uses an in-memory archive."""
import json
import sqlite3
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mods/night-desk-activity"))
import recap_store as archive
import recap_topics as recap


def check():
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
        db.close()
    print("Night Desk recap checks passed")


if __name__ == "__main__":
    check()
