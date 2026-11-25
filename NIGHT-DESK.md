# Night Desk

Windows용 Herdr 데스크톱 레이아웃입니다. Night Desk의 레이아웃, 색상 테마, 사무실, 화면 모듈은 이 폴더에서 관리합니다.

- `layouts/night-desk.json`이 화면 배치와 패널을 연결합니다.
- `themes/night-desk.json`이 터미널 색상을 정합니다.
- `mods/night-desk-activity`에 동물, 책상, 서브에이전트와 Codex 잔량이 있습니다.
- `mods/night-desk-spaces`와 `mods/night-desk-pane`이 공간 목록과 터미널 이름표를 그립니다.
- `mods/night-desk-brand`, `mods/night-desk-status`, `mods/night-desk-switcher`가 헤더, 하단 바와 작업공간 전환을 담당합니다.

## 설치

Windows에서 **Herdr Desktop 0.1.18 이상**을 설치하고 한 번 실행한 뒤 PowerShell에서 아래 명령을 실행합니다.

```powershell
git clone https://github.com/puppyjih/herdr-file-transfer-sftp-windows.git
cd herdr-file-transfer-sftp-windows
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\install-night-desk.ps1
```

설치 스크립트가 레이아웃, 테마, Files 모드를 기본 설정 폴더인 `%USERPROFILE%/.config/herdr-app`에 복사합니다. 실행 중인 Herdr에서 자동으로 전환됩니다. Herdr가 닫혀 있다면 다음 실행 시 **Settings → Look → night-desk**에서 선택합니다. 기존 Files 모드가 있으면 그 모드를 사용하고, 바뀌는 Night Desk 파일은 `data/night-desk-installer`에 백업합니다. `-NoActivate`로 설치만 할 수 있습니다.

창 이동, Codex 잔량과 완료함은 Python 3이 설치되어 있어야 작동합니다. Codex 기능에는 로컬 Codex 기록이 필요합니다. 원격 Files 전송에는 Windows OpenSSH가 필요합니다.

Codex 잔량과 서브에이전트 표시는 이 PC의 Codex 및 Python 3을 사용합니다. 책상 위치와 공간 목록 순서는 Herdr의 `data`에서, 터미널에 붙인 별명은 `night-desk-names.json`에서 관리합니다. 라이선스와 원본 출처는 [NOTICE-NIGHT-DESK](NOTICE-NIGHT-DESK)에 있습니다.

공간 카드와 터미널 헤더의 얼굴은 사무실 캐릭터와 같은 원본을 사용합니다. `characters.js`에서 동물을 바꾼 뒤 Node.js와 Pillow가 설치된 환경에서 `python tools/build-portraits.py`를 실행하면 아이콘도 함께 갱신됩니다.

하단 **완료함**에는 Night Desk에서 확인된 로컬 Codex 대화의 완료 결과가 모입니다. 처음 적용하기 전 결과는 **전체**에 있고, 이후 완료된 작업은 **미확인**에 나타납니다. 같은 메인 작업의 답변은 한 묶음이며, 답변을 열거나 직접 읽음으로 표시하면 읽음 상태가 저장됩니다.

Herdr Desktop 0.1.18에서 로컬 터미널 제목 바를 잡고 끌면 실행 중인 터미널을 옮길 수 있습니다. 다른 창의 가운데에 놓으면 전체 영역을 표시하고 자리를 교환합니다. 가장자리에서는 붙일 절반 영역을 표시합니다. 기존 탭 제목에 놓으면 그 탭에 추가되고, 탭 줄의 빈 곳이나 **+ 새 탭에 놓기**에 놓으면 새 탭으로 분리됩니다. 제목이나 역할을 클릭하면 이름을 편집합니다. 제목 바 끌기는 같은 로컬 작업공간 안에서 동작합니다.
