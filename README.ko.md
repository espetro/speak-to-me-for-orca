# Speak to Me for Orca

[English](README.md)

<p align="center"><a href="https://github.com/impinethanku/speak-to-me-for-orca/releases"><img src="docs/badges/release.svg" alt="release" height="28"></a> <a href="LICENSE"><img src="docs/badges/license.svg" alt="license" height="28"></a> <a href="https://orca.dev/download"><img src="docs/badges/orca.svg" alt="Orca version" height="28"></a> <a href="#%EC%84%A4%EC%B9%98"><img src="docs/badges/platforms.svg" alt="platforms" height="28"></a></p>

**TL;DR:** Speak to Me는 최근 활동한 Orca 채팅 최대 40개에서 새 답이 오면 소리 내어 읽어 줍니다. 사이드바를 닫아도 되고, 봇마다 목소리를 따로 정할 수 있습니다. Windows, Mac, Linux에서 됩니다.

<img src="docs/cover.png" alt="Speak to Me: 큰 재생 버튼 옆에서 답을 소리 내어 읽고, 지금 읽는 단어를 표시한 모습">

https://github.com/user-attachments/assets/853a3833-e805-4354-b223-b188cc09b556

자리를 비운 사이에 에이전트가 일을 끝냈는지 궁금했던 적 있나요?

책상에서 떨어져 있어도 에이전트가 하는 말을 이어폰으로 듣고 싶었습니다. Speak to Me는 최근 활동한 Orca 채팅 최대 40개에서 새 답이 오면 소리 내어 읽어 줍니다. 사이드바를 닫아도 계속 읽습니다.

한국어 답은 한국어로 읽습니다. 메뉴와 설정은 영어로 나옵니다.

Windows, Mac, Linux에서 쓸 수 있습니다. Microsoft 온라인 목소리는 셋 다에서 되고, 읽을 글이 Microsoft로 전송됩니다. Windows에서는 인터넷 없이 쓰는 목소리도 고를 수 있습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-demo-dark.gif">
  <img src="docs/stm-demo-light.gif" alt="새 답이 오면 단어를 표시하며 읽고, 한 문장 뒤로 갔다가 지난 답을 다시 듣는 모습">
</picture>

## 이렇게 읽어 줍니다

- **일하는 중의 짧은 말:** "로그 확인 중입니다" 같은 말을 바로 읽고, 끝나면 답을 읽습니다.
- **누구의 답인지:** 보고 있지 않은 채팅에서 답이 오면 "From Research."처럼 봇 이름을 먼저 말합니다. 봇이 없는 채팅은 채팅 제목을 말합니다.
- **새로운 것만:** 읽는 중에 내가 답을 보내면 멈춥니다. 에이전트가 답한 뒤에도 일을 계속하면 마지막 답이 나올 때까지 기다립니다.
- **첫 답부터:** 새 채팅의 첫 답도 빠뜨리지 않습니다.
- **하나씩:** 다른 채팅의 답은 차례를 기다립니다.
- **두 번 읽지 않음:** 이미 들은 답이나 새 메시지를 보내 지나간 답은 다시 읽지 않습니다. 패널에서 직접 듣는 동안 나머지는 기다립니다.
- **쓸데없는 건 빼고:** 링크, 커밋 해시, ID, 화살표, 이모지는 읽지 않습니다. 링크나 파일만 있는 줄도 건너뜁니다. "설치 안내"처럼 뜻이 있는 링크 글자는 읽고, "열기"나 "보기"처럼 누르라는 말은 뺍니다. 내 컴퓨터나 집 네트워크 주소로 가는 링크만 있는 줄도 건너뜁니다. 코드는 있다고만 말하고, 경로는 파일 이름만 읽습니다. 링크와 ID는 설정에서 다시 켤 수 있습니다. 봇끼리 주고받은 글과 Orca의 "Look around" 제안은 읽지 않습니다.

## 목소리로 구분하기

봇마다 목소리를 다르게 해 두면 화면을 안 봐도 누구의 답인지 알 수 있습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-bots-dark.png">
  <img src="docs/stm-bots-light.png" alt="봇 목소리와 봇 추가를 설명한 그림">
</picture>

- **봇 목소리:** 온라인이든 오프라인이든 고르면 바로 들려줍니다. ×를 누르면 평소 목소리로 돌아갑니다.
- **봇 추가:** Orca 봇 중에서 고릅니다. 봇이 아닌 채팅은 평소 목소리로 읽습니다.
- 속도, 높낮이, 음량은 모든 목소리에 같이 적용됩니다. 오프라인 목소리는 높낮이를 바꿀 수 없습니다.
- 봇의 답을 듣는 중에 패널 아래에서 목소리를 바꾸면 그 봇의 목소리가 바뀝니다.
- 봇에 지정한 목소리를 사용할 수 없으면 평소 목소리로 읽습니다. 오프라인 목소리를 온라인으로 바꾸지는 않습니다.
- 이 부분은 Orca에 봇이 있어야 나옵니다.

## 단축키

| 누를 것 | 하는 일 |
| --- | --- |
| `Ctrl+M` | 읽기를 켜고 끕니다. 켰는지 껐는지 말해 줍니다. 끄면 읽던 것도 멈춥니다. |
| `Ctrl` 두 번 | 다음 답으로 넘어갑니다 |
| `Ctrl+Alt+R` | 읽던 것을 멈춥니다. 읽고 있지 않으면 마지막 답을 다시 읽습니다. |

Mac에서는 마지막 단축키가 `Control+Option+R`이고 나머지는 같습니다. 한글 입력 중에 `Control+M`이 작동하지 않으면 영문 입력으로 바꾼 뒤 다시 누릅니다.

Windows에서는 다른 앱이 앞에 있어도 이 단축키가 작동합니다. 누른 키는 그 앱에도 그대로 전달됩니다. Orca 안에서만 쓰려면 패널의 Shortcuts에서 **Also outside Orca**를 끕니다.

패널이 앞에 있을 때는 `Space`로 재생하거나 일시 정지합니다. `←` `→`로 한 문장씩 옮기고 `Esc`로 끝냅니다.

### 상태 표시줄

Orca 화면 아래쪽 상태 표시줄의 **Speak to Me**에서 읽기 상태를 볼 수 있습니다. 누르면 읽기가 켜지고 꺼집니다.

| 상태 표시줄 | 뜻 |
| --- | --- |
| ▶ **Speak to Me** | 새 답을 읽는 중 |
| ❚❚ **Speak to Me** | 꺼 둠 |
| ⓘ **Speak to Me** | 패널을 한 번 열면 시작됩니다 |
| ⚠ **Speak to Me** | 음성 서비스 오류가 재시도 후에도 해결되지 않아 답을 읽지 못했습니다. `Ctrl+Alt+R`을 눌러 다시 들을 수 있습니다. |

답을 읽는 동안에는 **Speak to Me** 왼쪽에 두 가지가 더 나옵니다. 빨간 ■를 누르면 지금 답을 멈추고 다음 답으로 넘어갑니다. 그 옆에는 읽고 있는 봇과 채팅 이름이 나오고, 누르면 그 채팅이 열립니다. 봇 이름과 채팅 제목을 몇 글자까지 보여 줄지는 패널의 Reading에서 정합니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-status-dark.png">
  <img src="docs/stm-status-light.png" alt="답을 읽는 중인 Orca 상태 표시줄. 멈춤, 읽고 있는 봇과 채팅, Speak to Me 세 곳에 번호를 붙임">
</picture>

## 패널

열어 두지 않아도 됩니다. 다시 듣고 싶을 때 쓰면 됩니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-panel-dark.png">
  <img src="docs/stm-panel-light.png" alt="번호 여섯 개로 설명한 Speak to Me 패널">
</picture>

1. **읽기 켜고 끄기:** `Ctrl+M`이나 상태 표시줄과 같습니다.
2. **설정:** 목소리, 속도, 읽을 내용, 단축키를 바꿉니다.
3. **답:** 내 질문과 답입니다. 재생을 누르면 이 채팅의 어떤 답이든 다시 들을 수 있습니다.
4. **지금 읽는 답:** 여기서 멈춥니다. 읽는 문장과 단어가 표시됩니다. 문장을 누르면 거기부터 읽습니다.
5. **재생 버튼:** 한 문장 앞뒤로 가거나 멈춥니다.
6. **목소리:** 듣는 중에도 즐겨찾기한 목소리로 바꿀 수 있습니다.

패널은 보고 있는 채팅을 따라갑니다. 긴 답에는 **Show all**이 나옵니다.

## 설치

Orca 1.4.248 이상이 필요합니다. Windows 11, macOS 15, Ubuntu 26.04에서 확인했습니다.

1. **Windows와 Linux:** FFmpeg를 설치하고 Orca를 다시 시작합니다. 소리를 낼 때 FFmpeg의 `ffplay`를 씁니다. Mac은 따로 설치할 것이 없습니다.

   Windows에서는 PowerShell을 열어 실행합니다.

   ```sh
   winget install Gyan.FFmpeg
   ```

   Ubuntu에서는 터미널을 열어 실행합니다.

   ```sh
   sudo apt install ffmpeg
   ```

2. Orca 설정 → Plugins에서 "Speak to Me"를 검색합니다. 검색되지 않으면 커뮤니티 마켓플레이스를 먼저 추가합니다. 주소는 `https://github.com/stablyai/orca-community-plugins.git`, ref는 `main`입니다. 다시 검색하거나, 터미널을 열어(필요하면 Orca 설정 → General에서 CLI를 등록합니다) 아래 명령을 실행합니다.

   ```sh
   orca plugin install impinethanku/speak-to-me-for-orca
   ```

   Linux에서는 `orca` 대신 `orca-ide`를 씁니다. Linux의 `orca`는 GNOME 화면 낭독기입니다.
3. 권한 요청을 승인합니다. Orca의 채팅 파일을 읽고 소리를 내려면 전체 권한이 필요합니다.
4. **패널을 한 번 엽니다.** 오른쪽 사이드바의 **Speak to Me**입니다. 이때 목소리와 설정이 저장되고, 그 뒤부터 읽습니다. 패널은 다시 닫아도 됩니다.

원래의 Whalesong을 쓰고 있다면 꺼 주세요. 켜 두면 같은 답을 두 번 듣게 됩니다.

## 설정

패널에서 톱니바퀴를 누릅니다.

### 목소리

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-voice-dark.png">
  <img src="docs/stm-voice-light.png" alt="목소리 설정을 하나씩 설명한 그림">
</picture>

- **Voice:** 목소리를 고르고 들어 본 뒤 별을 눌러 즐겨찾기에 넣습니다. 즐겨찾기는 10개까지이고, 끌어서 순서를 바꿉니다.
- **Speed:** 처음에는 1.25배입니다. 목소리를 바꿔도 그대로입니다.
- **Pitch, Volume:** 높낮이와 음량입니다.

| | 온라인 목소리 | 오프라인 목소리 |
| --- | --- | --- |
| 쓸 수 있는 곳 | Windows, Mac, Linux | Windows |
| 소리 | 자연스럽고 언어가 많음 | 기계음에 가까움 |
| 단어 표시 | 됨 | 안 됨 |
| 높낮이 | 바꿀 수 있음 | 고정 |
| 인터넷 | 필요 | 필요 없음 |
| 읽을 글 | Microsoft 음성 서비스로 전송 | 내 컴퓨터에만 있음 |

평소 목소리가 오프라인이어도 봇에 온라인 목소리를 정해 두면, 그 봇의 답은 Microsoft로 전송됩니다.

### 읽을 내용

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-reading-dark.png">
  <img src="docs/stm-reading-light.png" alt="읽을 내용 설정을 하나씩 설명한 그림. 상태 표시줄의 봇 이름과 채팅 제목 길이 포함">
</picture>

| 설정 | 설명 |
| --- | --- |
| **Read** | 일하는 중의 말까지 들을지, 답만 들을지 |
| **Highlight each word** | 패널에서 들을 때 단어를 표시합니다. 온라인 목소리만 됩니다. |
| **Bot name in status bar** | 답을 읽는 동안 상태 표시줄에 봇 이름을 몇 글자까지 보여 줄지. 0이면 안 보입니다. |
| **Chat title in status bar** | 채팅 제목을 몇 글자까지 보여 줄지. 0이면 안 보입니다. |
| **Code** | 있다고만 말하기, 전부 읽기, 건너뛰기 |
| **One-line commands** | 짧은 명령은 읽게 할 수 있습니다. |
| **Links** | 건너뛰기, 사이트 이름만, 전체 주소 |
| **File paths** | 파일 이름만, 전체 경로, 건너뛰기 |
| **Commit hashes, IDs** | 건너뛰기, "an ID"라고 말하기, 전부 읽기 |
| **Tables** | 한 줄씩 읽기, 있다고만 말하기 |

### 읽지 않을 것과 단축키

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-quiet-dark.png">
  <img src="docs/stm-quiet-light.png" alt="읽지 않을 봇과 단어, 단축키, Orca 밖에서도 쓰기 설정을 설명한 그림">
</picture>

| 설정 | 설명 |
| --- | --- |
| **Bots** | 이 봇들의 답은 저절로 읽지 않습니다. |
| **Replies with** | 이 단어가 든 답은 통째로 읽지 않습니다. |
| **Lines with** | 이 단어가 든 줄만 빼고 읽습니다. |
| **Shortcuts** | Orca가 쓰지 않는 키 중에서 고릅니다. |
| **Also outside Orca** | Windows에서만 있습니다. 다른 앱이 앞에 있어도 단축키가 작동합니다. |
| **Reset everything to defaults** | 설정을 처음으로 돌립니다. 즐겨찾기, 봇 목소리, 읽지 않기로 한 봇과 답은 남습니다. |

- 읽지 않기로 한 답도 패널에서 직접 들을 수 있습니다.
- 새 단축키는 Orca를 다시 시작하면 적용됩니다. 바로 쓰려면 Orca 설정 → Shortcuts에서 **Edit file in Orca** 옆 메뉴의 **Reload from disk**를 누릅니다.

패널은 Orca의 밝은 테마와 어두운 테마를 따라갑니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-themes-dark.png">
  <img src="docs/stm-themes-light.png" alt="밝은 테마와 어두운 테마의 패널을 나란히 놓은 그림">
</picture>

## 개인정보

- 채팅은 내 컴퓨터에서 읽기만 하고 바꾸지 않습니다. 답을 따로 모아 두지도 않습니다. 재생이나 Windows 오프라인 음성 처리에 임시 파일이 필요한 경우, 임시 폴더에 만들고 사용 후 삭제합니다.
- **온라인 목소리**는 읽을 글을 Edge의 소리 내어 읽기에 쓰이는 음성 서비스로 보냅니다. 온라인 목소리를 쓰는 데 별도 계정은 필요하지 않습니다.
- **오프라인 목소리**는 Windows에 들어 있는 것이고, 아무것도 밖으로 나가지 않습니다.

<details>
<summary><b>읽는 파일과 저장하는 파일</b></summary>

- 읽는 것: Orca의 채팅 기록(Windows는 `%APPDATA%\orca`), 어느 채팅이 화면에 있는지 알기 위한 창 배치, 봇 이름이 든 `bot.json`, 터미널에서 쓰는 Claude Code와 Codex의 대화 기록 파일
- 저장하는 것: 패널 설정, 임시 폴더의 작은 파일 두 개(`speak-to-me-prefs.json`, `speak-to-me-muted.json`), 바꾼 단축키(Orca의 `~/.orca/keybindings.json`)
- 전체 권한은 내 계정으로 일반 프로그램처럼 실행된다는 뜻입니다. 위 파일을 읽고, 음성 서비스에 연결하고, 소리를 내는 데 씁니다(Windows와 Linux는 `ffplay`, Mac은 `afplay`, 오프라인 목소리는 PowerShell).

</details>

## 소리가 안 날 때

- 상태 표시줄에 나온 글을 위 표에서 찾아봅니다.
- Windows와 Linux에서는 터미널에 `ffplay -version`을 입력해 봅니다. 없다고 나오면 FFmpeg를 설치하고 Orca를 다시 시작합니다.
- `orca plugin logs impinethanku.speak-to-me`를 실행하면 무엇을 하고 있는지 나옵니다.

플러그인을 완전히 끄려면 `orca plugin disable impinethanku.speak-to-me`를 실행합니다.

## 의견

버그를 찾았거나 제안 사항이 있으면 [이슈](https://github.com/impinethanku/speak-to-me-for-orca/issues)를 남겨 주세요.

## 만든 사람들

Speak to Me는 Adam Sadler의 [Whalesong](https://github.com/adamski93/whalesong-for-orca)을 바탕으로 만들었습니다. Whalesong은 사이드바 패널의 답마다 재생 버튼을 달아 줍니다. Speak to Me는 여기에 사이드바를 닫아도 여러 채팅의 새 답을 읽어 주는 기능, 봇별 목소리, 단축키, 상태 표시줄 스위치, 오프라인 목소리를 더했습니다. 음성 서비스에 연결하고 재생하는 부분은 [Read Aloud for Orca](https://github.com/shu-vro/orca-read-aloud)에서 왔습니다. 둘 다 MIT 라이선스이고, 고지는 [LICENSE](LICENSE)에 있습니다. 개발 메모는 [CONTRIBUTING.md](CONTRIBUTING.md)에 있습니다.
