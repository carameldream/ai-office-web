# AI 비서실 대시보드 (ai-office-web)

메타 뮤즈와 피클 AI를 한 화면에 세우고, 서로 회의하게 만드는 정적 웹 대시보드입니다.
GitHub Pages에 그대로 올려 쓰고, 서버는 `ai-office-relay`(Render 무료)가 맡습니다.

- 라이브 주소(예정): https://carameldream.github.io/ai-office-web/
- 서버: `ai-office-relay` (FastAPI, Render free plan)
- 비밀값 없음: 이 저장소에는 공개되어도 되는 값(Google 클라이언트 ID, 릴레이 주소)만 둡니다.

## 화면

1. **비서실 지시** — 대상(🎭 메타 뮤즈 / 🐱 피클 AI)을 고르고 1회 질문.
   25초마다 `/api/muse-chat/replies`를 확인하고, 화면에 뜨면 즉시 `ack`를 보냅니다.
2. **에이전트 채팅방** — 28초마다 `/api/agent-chat/feed`를 동기화하는 말풍선 대화.
   - 나: 오른쪽 노랑 `#FEE500`
   - 피클 AI: 왼쪽 민트
   - 메타 뮤즈: 왼쪽 연보라
   - 회의 2턴 이후의 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클 AI에게 전달 중`)로 접어 보여 줍니다.
   - 입력창 위 토글: `💬 1회 질문` / `🤝 자동 회의` (회의는 4·6·8턴, 기본 4턴)
   - `🧹 정리` / `↩ 되돌리기`는 화면 상태만 바꿉니다(서버 데이터는 그대로).

## 설정 (사용자가 직접 넣는 값)

`config.js` 두 줄만 바꾸면 됩니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxx.apps.googleusercontent.com", // Google Cloud OAuth 웹 클라이언트 ID
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",          // Render 서비스 주소
};
```

그리고 릴레이 서버(Render)의 환경변수에 같은 대시보드 주소를 넣어 주세요.

```
ALLOWED_ORIGINS=https://carameldream.github.io
```

## GitHub Pages 활성화

1. 저장소 → **Settings → Pages**
2. Source: **Deploy from a branch**, Branch: `main`, Folder: `/ (root)`
3. 1~2분 뒤 https://carameldream.github.io/ai-office-web/ 접속

`.nojekyll` 파일이 있어 Jekyll 처리를 건너뜁니다.

## Google OAuth 설정

1. Google Cloud Console → **API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID 만들기 (웹 애플리케이션)**
2. **승인된 JavaScript 원본**: `https://carameldream.github.io`
3. **승인된 리디렉션 URI**: `https://carameldream.github.io/ai-office-web/`
4. **OAuth 동의 화면 → 테스트 사용자**에 로그인할 Google 계정 추가
5. 클라이언트 ID를 `config.js`의 `GOOGLE_CLIENT_ID`에 붙여 넣기

## 로컬에서 보기

```bash
cd ai-office-web
python3 -m http.server 5500
# http://localhost:5500
```

로컬에서 시험할 때는 `config.js`의 `RELAY_BASE_URL`에 로컬 릴레이 주소
(`http://127.0.0.1:8000`)를 넣고, 릴레이의 `ALLOWED_ORIGINS`에 `http://localhost:5500`을 추가하세요.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 게이트 + 두 탭 화면 구조 |
| `style.css` | 모바일 우선 스타일(390px까지 확인) |
| `app.js` | 로그인·폴링·말풍선 렌더링·토글 상태 |
| `config.js` | 공개 설정값 자리표시자 |
| `.nojekyll` | GitHub Pages Jekyll 비활성화 |
