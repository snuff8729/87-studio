# AI Image Generation Prompt Preset Manager

## 프로젝트 개요

NovelAI(NAI) V3~V5 및 ComfyUI를 활용하여 캐릭터 이미지 세트를 효율적으로 생성하고 관리하는 개인용 웹 애플리케이션.
포즈/제스처별 프롬프트 프리셋, 캐릭터 파츠·헤어, 그림체, 로라, 참조 이미지(NAI Vibe/Precise · ComfyUI SnapRef), 에셋 후처리(배경 투명화·외곽선), 스튜디오 에이전트를 통합 제공하며, 대량 생성 후 즐겨찾기·토너먼트로 최종 이미지를 선별하는 워크플로우를 지원한다.

## 라이선스

- **GPL-3.0-only** (`LICENSE` 파일, package.json `license`). NAIA2.0(DNT-LAB, GPL-3.0)의 한국어 태그 데이터를 변환·수정해 사용하므로 재라이선스됨. 선택 배경 제거 모델 `isnetis.onnx`(SkyTNT, Apache-2.0) 미러링 포함 — 출처·커밋·변환 내용은 `THIRD_PARTY_NOTICES.md`

## 기술 스택

### 프레임워크

- **TanStack Start** v1.132.0 — 풀스택 React 프레임워크
  - TanStack Router (파일 기반, 타입 세이프 라우팅)
  - TanStack Query (서버 상태 관리, 캐싱, 비동기 데이터 페칭)
  - Vite 7 (빌드 도구)
  - Server Functions (타입 세이프 RPC)
  - TanStack Virtual (가상 스크롤)
- **React 19.2**

### DB / ORM

- **SQLite** (better-sqlite3) — 로컬 파일 DB (`data/studio.db`)
- **Drizzle ORM** 0.45.1 — 타입 세이프 ORM
  - drizzle-kit 0.31.9으로 마이그레이션 관리 (0000~0033)
  - 스키마 파일에서 TypeScript 타입 자동 추론

### UI

- **shadcn/ui** (radix-maia 스타일)
  - 앱 셸: `Sidebar` (collapsible="icon"), `Breadcrumb`, `Sheet`, `ScrollArea`
- **Radix UI** (@base-ui/react)
- **Tailwind CSS** 4.0.6
- **Figtree** 폰트 (@fontsource-variable/figtree)
- **Hugeicons** 아이콘 (@hugeicons/core-free-icons, @hugeicons/react)
- **Sonner** (토스트 알림)

### 다국어 (i18n)

- 자체 구현 i18n 시스템 (`src/lib/i18n/`)
- **지원 언어**: English (`en`), 한국어 (`ko`)
- `I18nProvider` + `useTranslation()` 훅
- localStorage 저장 (`87studio-locale` 키), `<html lang>` 자동 설정
- dot-notation 키 경로, `{{param}}` 파라미터 보간 지원
- 기본 언어: 저장된 선택이 없으면 브라우저/OS 언어를 따르며(`navigator.languages`), 지원하지 않는 언어면 English로 폴백

### 프롬프트 에디터

- **CodeMirror 6** — 프롬프트 편집기
  - 단부루(Danbooru) 태그 자동완성 지원
  - `@{slot:name}` 구문 하이라이팅
  - `@{bundle:name}` 번들 참조 하이라이팅 및 자동완성
  - 존재하지 않는 번들 참조 경고 하이라이팅
  - 번들 참조 호버 툴팁 (내용 미리보기)
  - 가중치(weight) 구문 하이라이팅
  - 우클릭 컨텍스트 메뉴 (태그 정보 조회, 복사, 삭제, Danbooru 페이지 열기)
  - 에디터 헤더 (퀵 액션 툴)
  - 전체 화면 확장 편집 다이얼로그
  - 커스텀 다크 테마
  - React.lazy()로 지연 로딩 (`<Textarea>` 폴백)

### 이미지 저장 및 서빙

- 로컬 파일시스템 (`data/` 디렉토리)
  - 원본: `data/images/{projectId}/{jobId}_{seed}_{timestamp}.png`
  - 썸네일: `data/thumbnails/{projectId}/{동일 파일명}`
  - 투명본(배경 제거 파생): `data/cutouts/{projectId|quick}/{동일 파일명}`, 썸네일 `data/cutout-thumbnails/...` (원본은 비파괴 보존)
  - 다운로드 ZIP: `data/downloads/{downloadId}.zip` (5분 후 자동 삭제)
- 썸네일 자동 생성 (sharp 라이브러리, 장변 300px 기준, 원본 비율 유지)
- **이미지 서빙**: Vite 커스텀 플러그인(`serveDataFiles()` in `vite.config.ts`) + Nitro 미들웨어(`src/server/api/data-files.ts`)
  - 정적 서빙: `/api/images/`, `/api/thumbnails/`, `/api/cutouts/`, `/api/cutout-thumbnails/`, `/api/downloads/`, `/api/references/`, `/api/tag-images/`, `/api/bundle-previews/`, `/api/style-previews/`, `/api/lora-thumbs/`, `/api/agent-attachments/`
  - 동적 후처리 서빙: `/api/processed-images/:id?size=thumb|full&v=<hash>` (Nitro 미들웨어에서 외곽선 적용 + ETag/LRU 캐시)
- **데이터 디렉토리** (`STUDIO_DATA_DIR`, 기본 `./data`): DB·로그·이미지·썸네일·투명본·참조·다운로드·tag-images·에이전트 첨부 위치
  - DB에는 항상 논리 경로(`data/images/...`)가 저장되고, 디스크 접근 시 `src/server/data-dir.ts`(`dataPath()`)와 `src/server/data-fs.ts`(node:fs 래퍼)가 `STUDIO_DATA_DIR`로 매핑. 환경변수가 없으면 경로를 그대로 사용(동작 변화 없음)
  - drizzle.config.ts(`db:migrate`)도 `STUDIO_DATA_DIR`를 따름. 데모/테스트 서버를 실제 `./data`와 분리하는 용도 (vite dev의 cwd는 레포 루트여야 하므로 cwd 방식 대신 사용)

### 로깅

- 구조화된 JSON 로깅 (`src/server/services/logger.ts`)
- **로그 로테이션**: 5MB/파일, 최대 5개 (app.log + app.1~4.log)
- 파일: debug 이상, 콘솔: info 이상
- 저장 경로: `data/logs/`

### 비동기 처리

- 이미지 생성 큐는 서버 사이드 **in-memory 큐**로 관리
- **동시 요청은 1개**만 (순차 처리)
- **생성 간 간격(딜레이)**: 기본 500ms, 사용자가 UI에서 조절 가능 (0~30초)
- 프론트엔드에서 TanStack Query의 polling으로 진행률 확인 (진행 중 2초 간격)
- **서버 재시작 시 큐 자동 복구** (`recoverJobs()`: running→pending 리셋 후 재큐잉)

### 스타일링

- **디자인 규칙: `docs/design-rules.md`** — 새 화면/컴포넌트 작업 전에 반드시 확인 (사용 흐름·일관성·정보 흐름·시인성 원칙, 화면 골격, 액션 배치, ＋ Popover, 검색+필터, 선택 헤더, 기본값→덮어쓰기, 프롬프트 입력, 오버레이, 반응형, 체크리스트)

- Tailwind CSS 4 (Vite 플러그인)
- **다크 전용** (라이트 모드/테마 토글 없음, `<html className="dark">`, `:root`에 다크 값 정의)
  - 뉴트럴 그래파이트 베이스 (`--background: #111113`, `--card: #18181b`, `--sidebar: #0c0c0e`) + Rose→Coral 그라디언트 액센트 (`--primary: #ff6b8b`)
  - 브랜드 토큰: `--brand-from: #ff4d7d`, `--brand-to: #ff8a5c`, `--brand-gradient`, `--brand-glow`
  - 유틸리티 클래스: `.bg-brand-gradient`, `.shadow-brand-glow`
  - `<Button variant="brand">`는 화면당 단일 주 액션(Generate)에만 사용, 그 외는 `default`(solid `--primary`)
  - UI 스케일 설정은 유지
- **반응형 디자인**: 데스크톱 + 태블릿 + 모바일 대응

## 프로젝트 구조

```
src/
├── routes/                    # TanStack Router 파일 기반 라우팅
│   ├── __root.tsx             # 루트 레이아웃 (SidebarProvider 앱 셸, 브레드크럼 헤더, I18nProvider)
│   ├── index.tsx              # 대시보드 (프로젝트 목록, 진행 상태)
│   ├── workspace/
│   │   └── $projectId/
│   │       ├── route.tsx      # 워크스페이스 레이아웃
│   │       └── index.tsx      # 프로젝트 워크스페이스 (EditorShell: 씬 탭 + 선택 씬 뷰 + 히스토리, ?scene=)
│   ├── gallery/
│   │   ├── route.tsx          # 갤러리 레이아웃
│   │   ├── index.tsx          # 갤러리 (필터링, 즐겨찾기, 다운로드)
│   │   └── $imageId.tsx       # 이미지 상세
│   ├── characters/
│   │   └── index.tsx          # 캐릭터 파츠 라이브러리 (?tab=characters|presets|outfits|hair&id=&projectId=, ?tab=axes는 규칙 다이얼로그 열기)
│   ├── bundles/
│   │   └── index.tsx          # 프롬프트 번들 관리 (종류 Text·Wildcard)
│   ├── styles/
│   │   └── index.tsx          # 그림체 목록/상세 (MasterDetail, ?style=<id>)
│   ├── loras/
│   │   └── index.tsx          # 로라 목록/정보 (MasterDetail, ?lora=<name>, ComfyUI 로라 목록 또는 폴더 스캔)
│   ├── generate/
│   │   └── index.tsx          # 빠른 생성 (프로젝트 없이 직접 생성)
│   ├── queue/
│   │   └── index.tsx          # 생성 큐 상태 시각화
│   ├── tags/
│   │   └── index.tsx          # 태그 갤러리, 검색, 북마크
│   ├── metadata/
│   │   └── index.tsx          # 이미지 메타데이터 인스펙터 + 프로젝트 생성
│   ├── settings/
│   │   └── index.tsx          # 설정 (9개 섹션: General/Generation/ComfyUI/Agent/Appearance/Tag Search/Data/Storage/Help)
│   └── api/
│       └── agent/             # 에이전트 SSE 엔드포인트 (stream.ts, client.ts)
├── components/
│   ├── ui/                    # shadcn/ui 컴포넌트 (29개, resizable·command(cmdk) 포함)
│   ├── editor-shell/          # 에디터 공용 레이아웃 (빠른 생성, 워크스페이스)
│   │   ├── editor-shell.tsx       # 좌(탭+고정 Generate 푸터)/중앙/우 리사이즈·접기 패널, 모바일 Edit/Result/History 전환
│   │   ├── editor-header.tsx      # 에디터 헤더 (SidebarTrigger, 타이틀, 액션, 패널 토글)
│   │   ├── editor-left-panel.tsx  # 탭 헤더(배지) + 스크롤 본문 + 푸터 (fill 탭은 자체 스크롤)
│   │   ├── history-columns.ts     # 히스토리 폭 → 열 수 계산
│   │   ├── use-generate-shortcut.ts  # Ctrl/Cmd+Enter → Generate (에디터 입력 중에도, 다이얼로그 열림/비활성 시 무시)
│   │   └── use-editor-persist.ts  # 레이아웃/탭 localStorage 저장 (87studio-editor-layout:*, 87studio-editor-tab:*)
│   ├── quick-generate/        # 빠른 생성 컴포넌트 (프롬프트/캐릭터 탭, ImageViewer, HistoryStrip, 메타데이터 임포트)
│   ├── common/                # 공통 컴포넌트
│   │   ├── confirm-dialog.tsx     # 확인 다이얼로그
│   │   ├── master-detail.tsx      # 목록/상세 프레임 (리사이즈·접기, 폭 localStorage 87studio-master-detail:<id>, 모바일 목록→상세 + 뒤로가기)
│   │   ├── selection-bar.tsx      # 선택 모드 헤더 (✕·전체 선택·"n selected"·액션 슬롯) — 헤더 액션 영역에 렌더
│   │   ├── download-dialog.tsx    # 다운로드 다이얼로그
│   │   ├── expanded-textarea-dialog.tsx  # 전체 화면 텍스트 편집
│   │   └── image-detail-overlay.tsx     # 이미지 상세 오버레이
│   ├── gallery/               # 갤러리 컴포넌트
│   │   ├── gallery-toolbar.tsx    # 필터 칩 툴바 (칩·＋ Filter·정렬·카드 크기 슬라이더)
│   │   └── style-filter-dialog.tsx # ＋ Filter "그림체" (?style=)
│   ├── layout/                # 레이아웃 (앱 셸)
│   │   ├── app-sidebar.tsx        # 글로벌 사이드바 (collapsible icon, Create/Library 그룹, 큐 배지)
│   │   ├── app-header.tsx         # 상단 헤더 (SidebarTrigger + 브레드크럼)
│   │   ├── breadcrumb-context.tsx # BreadcrumbProvider, usePageHeader({items,count}), useBreadcrumb(), <HeaderActions selecting?> (헤더 우측 포털)
│   │   ├── sidebar-route-sync.tsx # 에디터 라우트 진입 시 사이드바 자동 접힘, 모바일 시트 닫기
│   │   └── nav-items.ts           # 네비게이션 항목, getActiveNavItem, isEditorRoute, shouldAutoCollapse
│   ├── onboarding/            # 온보딩 시스템
│   │   ├── welcome-dialog.tsx     # 환영 다이얼로그
│   │   ├── onboarding-overlay.tsx # 메인 오버레이 컨트롤러
│   │   ├── instruction-tooltip.tsx # 단계별 안내 툴팁
│   │   ├── spotlight-backdrop.tsx # 포커스 영역 하이라이트
│   │   └── completion-dialog.tsx  # 완료 다이얼로그
│   ├── prompt-editor/         # CodeMirror 기반 프롬프트 에디터 (12개)
│   │   ├── prompt-editor.tsx      # 메인 에디터 컴포넌트
│   │   ├── prompt-editor-header.tsx  # 에디터 헤더 (퀵 액션)
│   │   ├── danbooru-completion.ts # 단부루 태그 자동완성
│   │   ├── bundle-completion.ts   # 번들 참조 자동완성
│   │   ├── bundle-highlight.ts    # @{bundle:name} 하이라이팅
│   │   ├── bundle-tooltip.ts      # 번들 참조 호버 툴팁
│   │   ├── invalid-ref-highlight.ts  # 존재하지 않는 참조 경고
│   │   ├── placeholder-highlight.ts  # @{slot:name} 하이라이팅
│   │   ├── weight-highlight.ts    # 가중치 구문 하이라이팅
│   │   ├── editor-context-menu.tsx   # 우클릭 컨텍스트 메뉴
│   │   ├── expanded-editor-dialog.tsx  # 전체 화면 편집 다이얼로그 (에디터가 본문 높이를 채움, 빈 영역 클릭 → 포커스, 헤더에 태그 갤러리 버튼)
│   │   └── theme.ts               # 커스텀 다크 테마
│   ├── tag-gallery/           # 태그 갤러리 컴포넌트
│   │   ├── tag-gallery-content.tsx  # 태그 갤러리 콘텐츠
│   │   ├── tag-gallery-dialog.tsx   # 태그 갤러리 다이얼로그 (container 지정 시 Radix 다이얼로그 내부에 렌더)
│   │   └── use-tag-gallery.tsx      # useTagGallery() 훅 + appendTag (모든 프롬프트 입력의 태그 버튼 공용)
│   ├── loras/                 # 로라 UI: lora-list-editor(공용 줄 편집기 LoraListEditor/LoraRow/StrengthControl/TriggerChips), lora-picker(＋ Popover+Command), lora-detail(/loras 상세), scene-loras-section(SceneView), character-loras-field(Chars 탭), bulk-loras-dialog(선택 헤더 ⋯ "로라…"), applied-loras-list(생성 정보), lora-thumb, use-loras(쿼리 훅), use-lora-draft(디바운스 저장)
│   ├── styles/                # 그림체 UI: style-detail(/styles 상세, 800ms 자동 저장), style-choice-picker(공용 선택기 없음/하나/여러 개 + 랜덤/순서대로, StyleThumb), editor-style-bar(Prompt 탭 상단 1줄 그림체 바), engine-badge, scene-style-row, bulk-style-dialog(선택 헤더 ⋯ "그림체…"), use-styles(쿼리 훅)
│   ├── comfy/                 # ComfyUI 엔진 UI: comfy-settings-card(설정 카드 + SnapRef 상태), comfy-reference-panel(Refs 탭 SnapRef 패널), folder-browser-dialog(서버 폴더 찾아보기), workflow-browser-dialog(워크플로 등록), workflow-status-badge, comfy-generate(Generate 차단 이유·토스트), use-comfy(쿼리 훅)
│   ├── postprocess/           # 에셋 후처리 UI: postprocess-controls(헤더 버튼·Params 요약), postprocess-dialog(배경 투명화·외곽선 설정 + 실시간 미리보기), image-detail-postprocess-bar(단일 배경 제거/복원·원본 보기·배경 전환), use-postprocess(쿼리/URL 헬퍼·컨텍스트)
│   ├── library/               # 캐릭터 파츠 라이브러리 UI: library-list, owner-detail, preset-detail, rules-dialog(전역 축·부위 규칙 다이얼로그), axis-editor, areas-editor, condition-editor, combination-grid, default-hair-field, item-occlusion, item-variables, local-axes, library-images-section
│   ├── parts/                 # 공용 파츠 UI: axis-segmented, outfit-items-editor, hair-picker, preset-picker-popover
│   ├── agent/                 # 스튜디오 에이전트 UI: agent-provider(전역 상태·단축키·스트림), agent-window(플로팅 창)/agent-sheet(모바일), agent-body·session-list(세션), timeline·agent-row·agent-details·system-rows·turn-footer(타임라인), composer·composer-toolbar(모델·effort·모드)·slash-menu·attachment-tray·queued-panel·context-ring·gallery-picker-dialog(입력), agent-settings-card(설정), screen-reporter(현재 화면 보고), client-channel
│   ├── queue/                 # 큐 컴포넌트
│   │   └── queue-status-widget.tsx  # 큐 상태 위젯
│   └── workspace/             # 워크스페이스 컴포넌트
│       ├── workspace-title.tsx    # 헤더 타이틀 (썸네일, 이름 변경, 저장 상태)
│       ├── prompt-panel.tsx       # 프로젝트 프롬프트 편집 (general/negative)
│       ├── characters-panel.tsx   # Chars 탭: 로컬 draft + 디바운스 저장 + pending-saves 등록 (공용 CharactersEditor 사용)
│       ├── scene-rail.tsx         # SceneRail (중앙 좌측 씬 목록: 216px/56px, 검색+필터, 팩 그룹, 가상 스크롤) + useRailCompact/useCollapsedPacks. 선택 상태는 라우트가 소유
│       ├── scene-rail-prefs.ts    # 레일 너비 수동 토글(87studio-scene-rail:<id>, 기본 expanded), 접힌 그룹(87studio-scene-groups-collapsed:<id>)
│       ├── scene-search-filter.tsx # 검색 입력 + 입력 안 필터 버튼/칩/드롭다운 (레일·보드 공용)
│       ├── add-scene-popover.tsx  # ＋ 씬 추가 Popover (이름, 팩, 현재 씬 값 복사) — 레일/보드/빈 상태/모바일 시트 공용
│       ├── scene-add.ts           # defaultAddPackId, isDuplicateSceneName
│       ├── scene-selection.ts     # setChecked, visibleChecked, selectAllState (순수)
│       ├── scene-selection-header.tsx # 선택 헤더(✕·전체선택·n selected·장수/내보내기/⋯) + CompactSelectionHeader
│       ├── scene-filters.ts       # filterScenes/countByFilter (All·Reserved·No images), sortScenes
│       ├── scene-palette.tsx      # Ctrl/Cmd+K 씬 팔레트 (cmdk)
│       ├── scene-palette-shortcut.ts  # Ctrl/Cmd+K 단축키 (macOS는 Cmd만, 다이얼로그 열림 시 무시)
│       ├── scene-board-prefs.ts   # 보드 카드 크기 (87studio-scene-board-size:<id>)
│       ├── scene-card.tsx         # SceneCard, ReserveStepper, SceneMenuItems/SceneMenuButton (레일·보드 공용)
│       ├── project-pack-provider.tsx  # ProjectPackProvider(팩 컨텍스트 + 새 팩/팩 삭제 다이얼로그), PackMenuItems, MoveToPackSub, SceneMoveMenuItems, PackRenameInput (레일·보드·모바일 시트·선택 헤더 공용)
│       ├── reserve-summary.ts     # 예약 합계 (씬 수, 이미지 수)
│       ├── scene-view.tsx         # SceneView (선택 씬: SceneRecipePanel + 플레이스홀더 + 이미지 그리드) + SceneBoard (보드 모드 / 씬 모드 선택 그리드, 팩 그룹) + SceneEmptyState
│       ├── scene-context-bar.tsx  # SceneView 상단 1~2줄 바 (그림체·전역 축·로라·미리보기 토글)
│       ├── scene-recipe-panel.tsx # 씬 통합 레시피 패널 (SceneContextBar + 캐릭터 등장·파츠·헤어·위치 + 프롬프트 미리보기)
│       ├── scene-detail.tsx       # 씬 이미지 그리드 (정렬, 선택 모드, 일괄 작업)
│       ├── placeholder-editor.tsx # 플레이스홀더 값 에디터 (800ms 디바운스, 씬 전환 시 flush)
│       ├── placeholder-save-plan.ts  # 로컬 편집 → 저장 JSON 계산
│       ├── scene-pack-dialog.tsx  # 씬 템플릿 다이얼로그 셸 (3패널 Packs/Scenes/Editor + 고정 Apply 푸터, 모바일 스택). 상태·서버 호출·autosave flush 조정
│       ├── scene-templates/       # 씬 템플릿 다이얼로그 부품: packs-pane, scenes-pane(검색·체크박스·↑/↓), scene-editor(키별 CodeMirror, 800ms 자동저장, 전환/닫기 시 flush), row-menu(⋯ + 우클릭 공용 항목), text-prompt-dialog
│       ├── compare-dialog.tsx     # 이미지 비교 다이얼로그
│       ├── convert-to-template-dialog.tsx  # 프로젝트 씬 → 글로벌 씬 팩 변환
│       ├── parameter-popover.tsx  # 생성 파라미터 설정 (모델 선택 포함)
│       ├── reference-panel.tsx    # 참조 이미지 관리 (Vibe Transfer, Precise Control)
│       ├── generation-progress.tsx  # 진행률 표시
│       ├── import-dialog.tsx      # SD Studio JSON 임포트
│       └── tournament-dialog.tsx  # 이상형 월드컵 (토너먼트)
├── server/
│   ├── api/
│   │   └── data-files.ts      # Nitro 미들웨어: 정적 데이터 파일 서빙 + `/api/processed-images/:id` 동적 외곽선 렌더링
│   ├── db/
│   │   ├── schema.ts          # Drizzle 스키마 정의 (42개 테이블)
│   │   ├── index.ts           # DB 연결 (better-sqlite3)
│   │   └── migrations/        # drizzle-kit 마이그레이션 파일 (0000~0033)
│   ├── workers/
│   │   └── bg-remove-worker.mjs # ISNet Anime ONNX 배경 제거 워커 (child_process.fork, 유휴 5분 종료)
│   ├── services/
│   │   ├── prompt.ts          # 프롬프트 합성 로직
│   │   ├── nai.ts             # NAI API 클라이언트 (모델 선택 지원)
│   │   ├── generation.ts      # 생성 큐 관리 (큐 복구, 자동 배경 제거 포함)
│   │   ├── image.ts           # 이미지 저장, 썸네일 생성, 스토리지 관리
│   │   ├── postprocess.ts     # 에셋 후처리 설정 해석, 알파 감지, 외곽선 렌더링 + LRU 캐시, 미리보기
│   │   ├── bg-remove.ts       # ONNX 배경 제거 워커 관리, 단일/일괄 제거·복원
│   │   ├── download.ts        # 다운로드 ZIP 생성, 파일명 템플릿, 후처리 내보내기
│   │   ├── reference.ts       # 참조 이미지 처리 (Vibe 인코딩, Precise 리사이즈/레터박싱, SnapRef)
│   │   ├── lora-library.ts    # 로라 라이브러리 (이름 목록 = ComfyUI object_info 또는 models/loras 스캔, loras 행 자동 생성·트리거 읽기, 썸네일 캐시) + lora-files.ts(safetensors 헤더·폴더 스캔, fs만)
│   │   ├── comfy-*.ts         # ComfyUI 엔진: comfy-files(폴더·트리·읽기, fs만), comfy-http(HTTP·업로드·오류 문구, DB 없음), comfy-client(설정 URL·object_info·SnapRef 진단·샘플러 목록), comfy-workflows(등록·검사·id 추적), comfy-nodes(노드 묶음 설치·상태), comfy-snapshot(Generate/Retry 사본 + SnapRef 스냅샷), comfy-generate(1회 실행)
│   │   ├── agent/             # 스튜디오 에이전트 서버 (runner, llm-client, store, events, client-channel, tools/, undo/)
│   │   ├── writes/            # server fn과 에이전트 쓰기 도구가 공유하는 쓰기 핸들러
│   │   ├── data-registry.ts / data-files.ts  # 선택 데이터 매니페스트·다운로드/검증·설치 상태
│   │   ├── preview-image.ts   # 업로드 이미지 → 장변 512px webp 미리보기 (그림체로 저장)
│   │   └── logger.ts          # 구조화된 JSON 로깅 (로테이션)
│   └── functions/             # Server Functions (30개)
│       ├── agent.ts           # 스튜디오 에이전트 세션·메시지·승인·되돌리기·모델/옵션
│       ├── bundles.ts         # 프롬프트 번들 CRUD (텍스트·와일드카드), 번들 태그 관리
│       ├── characters.ts      # 캐릭터 관리 (생성/수정/삭제/복제/순서 이동)
│       ├── comfy.ts           # ComfyUI 설정·노드 설치·워크플로 등록/검사·SnapRef 상태
│       ├── danbooru.ts        # Danbooru API 연동 (태그 조회, 검색)
│       ├── data.ts            # 선택 데이터 상태 조회·업데이트 확인·설치/취소/삭제
│       ├── download.ts        # 이미지 다운로드 (ZIP, 필터링, 템플릿 파일명, 후처리 옵션)
│       ├── gallery.ts         # 이미지 조회/필터링
│       ├── generation.ts      # 이미지 생성 큐
│       ├── import.ts          # SD Studio JSON/ZIP 임포트
│       ├── inspect.ts         # 이미지 메타데이터 → 프로젝트 생성
│       ├── library.ts         # 캐릭터 파츠 라이브러리 (캐릭터·의상·헤어·코디·축·부위·조각)
│       ├── loras.ts           # 로라 목록/정보 (listLoras, getLora, updateLora, rereadLoraMeta, getLoraNames)
│       ├── postprocess.ts     # 에셋 후처리 설정·실시간 미리보기·단일/일괄 배경 제거·복원
│       ├── project-scene-packs.ts  # 프로젝트 씬 팩 관리 (생성/이름 변경/순서 변경/씬 이동·순서, 트랜잭션 + 소유 검증)
│       ├── project-scenes.ts  # 프로젝트별 씬 스냅샷
│       ├── projects.ts        # 프로젝트 CRUD
│       ├── queue.ts           # 큐 상태 조회 및 관리
│       ├── quick-generation.ts  # 빠른 생성 워크플로우
│       ├── references.ts      # 참조 이미지 관리 (업로드, 삭제, 파라미터 업데이트)
│       ├── scene-packs.ts     # 글로벌 씬 팩 관리 (listScenePacks는 sceneCount 포함, duplicateScenePack)
│       ├── scenes.ts          # 글로벌 씬 관리 (duplicateScene, reorderScenes)
│       ├── semantic.ts        # 자연어 태그 검색 (EmbeddingGemma)
│       ├── settings.ts        # API 키, 딜레이 설정
│       ├── storage.ts         # 스토리지 통계, 고아 파일 정리 (cutouts 포함)
│       ├── styles.ts          # 그림체 CRUD·복제·삭제(사용처 none 처리)·그림체로 저장(createStyleFromImage)
│       ├── tag-assist.ts      # 태그 자동완성·상세·검색 창·설명
│       ├── tag-bookmarks.ts   # 태그 북마크 CRUD 및 이미지 연결
│       ├── tournament.ts      # 토너먼트 랭킹 로직
│       └── workspace.ts       # 워크스페이스 데이터 집계
├── hooks/
│   └── use-mobile.ts          # 모바일(<768px) 감지 훅 (shadcn sidebar)
├── lib/
│   ├── placeholder.ts         # @{slot:name} 파싱/치환 유틸
│   ├── project-packs.ts       # 프로젝트 팩 순수 헬퍼 (이름 중복, " (2)" 접미사, 순서 교환)
│   ├── scene-templates.ts     # 씬 템플릿 다이얼로그 순수 로직 (복제 이름, 이동, 키 추천/이름 변경, 레이아웃 파싱)
│   ├── bundle.ts              # @{bundle:name} 참조 추출/치환 유틸
│   ├── style-bundles.ts       # 그림체 설정 순수 로직 (StyleParams, applyStyleToParams, appendStyleNegative, normalizeStyleFollow, jitterDelay; 테스트)
│   ├── styles.ts              # 그림체 선택 순수 로직 (StyleChoice, sanitizeStyleChoice, effectiveStyleChoice, snapshotChoice, resolveStyleForImage, prependStylePrompt, styleChoiceSummary; 테스트)
│   ├── loras.ts               # 로라 순수 로직 (LoraEntry, sanitizeLoras, mergeLoras, applyLorasToImage, @{sl:s<id>} 마커, prependTriggers, buildA1111Parameters; 테스트) + lora-meta.ts(safetensors 메타 → 트리거·기본 모델·썸네일) + png-text.ts(PNG iTXt 청크 삽입)
│   ├── comfy-*.ts             # ComfyUI 순수 로직 (comfy-types, comfy-refs, comfy-workflow-check, comfy-sync, comfy-run, comfy-samplers, comfy-fingerprint, comfy-issue-text; 테스트) + nai-to-sd.ts(NAI → SD 문법)
│   ├── postprocess.ts / outline.ts  # 에셋 후처리 설정/URL/해시·순수 2D EDT 캐릭터 외곽선 합성 (테스트)
│   ├── prompt-emphasis.ts     # 다양한 가중치 문법(`{tag}`, `[tag]`, `(tag:1.2)`, `2.0::tag::`) → 정규 `N::tag::` 통일 (테스트)
│   ├── preset-match.ts        # 코디 매칭·최상위 부위 필터 순수 헬퍼 (테스트)
│   ├── wildcard.ts            # 와일드카드 순수 로직 (번들 참조·모드·고정 옵션 파싱, 인라인 `||a|b||` 파싱, 이미지별 선택, 중첩 마커 치환, 미리보기; 테스트)
│   ├── agent/                 # 스튜디오 에이전트 순수 로직 (modes, options, history, undo, sync-draft, client-actions, parts-args, timeline, slash 등)
│   ├── use-bundles.ts         # 번들 데이터 React Query 훅
│   ├── utils.ts               # 일반 유틸리티 (cn 등)
│   ├── sd-studio-import.ts    # SD Studio JSON/ZIP/씬 번들/라이브러리 파서 (다중 슬롯 모드·가중치 정규화)
│   ├── nai-metadata.ts        # NAI 이미지 메타데이터 파서 (PNG tEXt, Stealth Alpha)
│   ├── character-positions.ts # 캐릭터 위치 스펙/해석 (순수, 테스트)
│   ├── nai-model-detect.ts    # NAI Source/Comment → 모델 ID 감지 (Full 추정 시 assumed 표시)
│   ├── nai-import.ts          # 메타데이터 → 프롬프트/파라미터 단일 매핑 (naiMetadataToParams, buildImport, mergeImportedParameters)
│   ├── prompt-tags.ts         # 프롬프트 태그 토큰 매칭 (promptTag 필터, 북마크 이미지)
│   ├── use-image-grid-size.ts # 갤러리 그리드 크기 훅 (sm/md/lg)
│   ├── onboarding/            # 온보딩 시스템
│   │   ├── index.ts           # 공개 API
│   │   ├── context.tsx        # React Context 프로바이더
│   │   ├── steps.ts           # 온보딩 단계 정의 (9단계)
│   │   └── types.ts           # 타입 정의
│   └── i18n/                  # 다국어 시스템
│       ├── index.ts           # 공개 API (I18nProvider, useTranslation)
│       ├── context.tsx        # React Context 프로바이더
│       ├── t.ts               # 번역 함수 팩토리
│       ├── types.ts           # 타입 정의 (Locale, TranslationKeys)
│       ├── en.ts              # 영어 번역
│       └── ko.ts              # 한국어 번역
├── router.tsx                 # TanStack Router 설정
├── routeTree.gen.ts           # 자동 생성 라우트 트리
└── styles.css                 # Tailwind CSS 글로벌 스타일
data/
├── studio.db                  # SQLite DB 파일
├── images/                    # 생성된 이미지 원본
│   └── {projectId}/           # 프로젝트별 하위 폴더
├── thumbnails/                # 썸네일
│   └── {projectId}/
├── references/                # 참조 이미지 (Vibe Transfer, Precise Control)
│   └── {projectId}/
├── downloads/                 # 임시 다운로드 ZIP (5분 후 자동 삭제)
└── logs/                      # 서버 로그 (로테이션)
    └── app.log
public/
└── danbooru-tags.json         # 단부루 태그 데이터 (자동완성용)
start.sh                       # Linux/macOS 간편 실행 스크립트 (Node.js 자동 다운로드)
start.bat                      # Windows 간편 실행 스크립트
scripts/smoke/workspace.mjs    # 워크스페이스 브라우저 스모크 (playwright-core, 128 씬 목업, 쓰기 차단; 씬 템플릿 다이얼로그 1440/390 포함)
scripts/smoke/templates.mjs    # 씬 템플릿 다이얼로그 스모크 (NAI_MOCK 서버 전용, 실제 쓰기: 팩/씬/키 CRUD·복제·이동·자동저장·선택 적용, DB 읽기전용 교차검증)
scripts/smoke/scene-characters.mjs  # 씬별 등장 캐릭터 스모크 (NAI_MOCK 서버 전용, 실제 쓰기: 등장 기본값·씬 Default/On/Off/Replace·일괄 대화상자·생성 resolved_prompts/metadata 검증·390 스크린샷, DB 읽기전용 교차검증)
scripts/smoke/positions.mjs    # 캐릭터 위치 스모크 (NAI_MOCK 서버 전용, 실제 쓰기: 기본/씬 오버라이드/일괄/터치 드래그/생성 metadata 검증, DB 읽기전용 교차검증)
scripts/smoke/browse.mjs       # 브라우즈 페이지 스모크 (대시보드/갤러리/번들/태그/큐/설정/메타데이터, 갤러리 승률 필터·일괄 태그·북마크 추가, server fn 응답 목업, 1440·390, 쓰기 차단)
scripts/smoke/sd-paste.mjs     # SD→NAI 붙여넣기 변환 스모크 (NAI_MOCK 서버 전용, 쓰기 없음: 변환·토스트 되돌리기·Ctrl+Z·NAI 텍스트 무변환·설정 토글 OFF)
scripts/smoke/quick-parts.mjs  # Quick Generate 파츠 스모크 (NAI_MOCK 서버 전용, 새 seed 필요: 라이브러리 데이터는 DB에 직접 삽입, 연결·의상·글로벌 축·미리보기·Empty 배지·생성 resolved_prompts·image_axis_values/links·라이브러리 Images(N)·새로고침 유지·헤어 줄(캐릭터 기본 헤어 → 의상 목록 헤어 교체·미리보기·새로고침 유지)·연결 끊김·일반 캐릭터)
scripts/smoke/parts.mjs        # 캐릭터 파츠 스모크 (중첩 부위·조각 부위·변수·코디 이미지·헤어 포함; NAI_MOCK 서버 전용, 새로 seed한 DB 필요: 라이브러리 CRUD·조건·미리보기·Chars 탭 연결·씬 Parts·일괄 축·생성 resolved_prompts·분리; 헤어 = 헤어 탭 CRUD(kind·Hair 부위·가림 없음)·캐릭터 기본 헤어 미리보기·코디 헤어 → 기본 의상 불러오기·씬 헤어 줄 출처·의상만 바꿔도 헤어 유지·헤어 없음/되돌리기·생성 hairEntry·헤어 item/코디 링크·이미지 상세·갤러리 "Hair:" 칩·390)
scripts/smoke/queue.mjs        # 생성 큐 스모크 (NAI_MOCK 서버 전용, 실제 쓰기: 배치 생성·진행 카드·일시정지·드래그 재정렬·취소·실패/재시도·결과 이미지 검증, DB 읽기전용 교차검증)
scripts/smoke/styles.mjs       # 그림체 스모크 (NAI_MOCK 서버 전용, 새 seed 필요(시작 시 그림체 sm-water/sm-oil/sm-ink·프로젝트/씬 선택·미리보기·image_styles를 DB에 직접 넣음), 실제 쓰기: /styles ＋ New 엔진 선택(NovelAI/ComfyUI)·엔진 전환 확인·다른 엔진 그림체 안 보임/"다른 엔진용" 표시 + 생성에서 건너뜀·생성/이름 중복/자동 저장/A→B→A/복제/삭제(사용처 안내)·Params 하나 → 생성 prompt/negative/설정/metadata.style/image_styles·여러 개 순서대로·씬 "이 씬만"/되돌리기/고르기 전 하나·여러 개는 따름 유지·일괄 "그림체…"·그림체로 저장(갤러리/메타데이터 업로드/텍스트 번들 전환)·갤러리 ?style=·이미지 상세·/styles에서 연 오버레이 detailStyle 순회·Quick 여러 개 순서대로, 1440/390)
scripts/smoke/wildcard.mjs     # 와일드카드 번들 스모크 (NAI_MOCK 서버 전용, 실제 쓰기: 번들 에디터(스위치·모드·개수·배지·Add bundle)·워크스페이스 순차 4장·Quick :random/:seq/고정 옵션/번들 참조 줄·갤러리 promptTag, 인라인 `||a|b||`(씬 값 + 번들 옵션 줄 안 중첩: 에디터 하이라이트·툴팁, 저장 프롬프트에 `||`/마커 없음, metadata 인라인 픽, 이미지 상세 1440/390, Quick, 단일 `|` 유지), DB 읽기전용 교차검증)
scripts/smoke/fake-comfy.mjs   # 가짜 ComfyUI 서버 (`--port 8199 [--fail-validation] [--fail-exec] [--history-delay ms] [--images n] [--log file]`; /system_stats·/object_info(픽스처)·/prompt(본문을 jsonl에 기록, COMBO 값 검증)·/history·/view(sharp PNG)·/interrupt; `GET /queue`(아직 안 끝난 프롬프트); `POST /__control`로 down·실패·지연·장수 토글 + 진행 중 프롬프트에 `interruptExternal`(ComfyUI에서 중단) / `vanish`(대기열에서 삭제), `GET /__state`)
scripts/smoke/comfy.mjs        # ComfyUI 엔진 스모크 (NAI_MOCK 서버 + fake-comfy 전용, 새 seed 필요, 실제 쓰기; `FAKE_COMFY`, `COMFY_FIXTURE_DIR`(픽스처 복사 위치): 설정·노드 설치·등록·배지, 워크스페이스 2씬×2·Quick, 시드/본문/metadata 교차검증, 2장 실행, 연결 끊김·node_errors·재저장 Retry·준비 안 됨 Retry, 없는 값 경고(등록·배지·Params, Generate 허용) → 2씬 중 1씬 검증 실패 → 고친 저장본 → 재시도 시 대기 씬까지 새 사본, ComfyUI에서 중단/삭제 문구 + 재시도, 재설치 시 옛 파일 제거, extra_pnginfo, 실행 중 일시정지/취소 interrupt, 이름 변경/삭제/복원, 1440/390)
scripts/smoke/loras.mjs        # 로라 스모크 (NAI_MOCK 서버 + fake-comfy 전용, 실제 쓰기, 같은 데이터로 재실행 가능(시작 시 스모크 프로젝트·라이브러리 캐릭터·그림체의 로라 상태를 DB로 초기화); 픽스처 복사본에 헤더만 있는 가짜 safetensors(fake object_info의 로라 이름 전부, bibi_v6 trigger_phrase, crosscore ss_tag_frequency, 한자 이름 + .preview.png)와 87 LoRA 노드가 든 `로라.json`을 만듦: /loras 목록·키워드·썸네일·기본 강도, ComfyUI 꺼짐 → 폴더 목록, 프로젝트/라이브러리 캐릭터/씬(끄기 포함)/그림체 로라 → 87 LoRA 노드 `loras`·트리거 자리·image_loras·metadata.loras·PNG iTXt, Quick 와일드카드 그림체 2옵션, NovelAI 무적용, 87 LoRA 노드 없는 워크플로 경고, 이미지 상세·갤러리 ?lora=·번들로 저장, 씬 템플릿 → 적용, 1440/390)
scripts/smoke/fake-llm.mjs     # 가짜 OpenAI 호환 LLM (`--port 8299 [--log file]`, 로그 기본 OS 임시 폴더; `[[s:<시나리오>]]` 마커로 응답 선택: text·think·tools·bad-json·images·sql-settings·sql·sql-tag(prompt_has_tag)·slow·long; 제목/요약 요청은 `Fake title`/`Fake summary`, `ping` 도구 요청엔 도구 호출; `POST /__control {failNext: auth|context|network, delayMs}`, `GET /__state`, `GET /__requests?since=N`)
scripts/smoke/agent.mjs        # 스튜디오 에이전트 스모크 (NAI_MOCK 서버 + fake-llm 전용, 실제 쓰기: 설정 카드·연결 확인, 단축키(/·워크스페이스·갤러리·Quick)·창 이동/크기 유지, 텍스트·제목·안 읽음 점, Thinking, 도구 그룹·펼침·↗, 화면 JSON, 잘못된 인자, view_images(image_url·오버레이), settings 조회 차단, Stop·대기 메시지 자동 전송, 인증 오류 + 다시 시도, /rename /new /clear /compact·자동 압축, 📎 갤러리 첨부, 보관/복원/삭제, 390 시트·상세 시트; 2단계(`SMOKE_ONLY=write`): 모드·승인 카드·계획·쓰기 도구·되돌리기·Quick/예약 클라이언트 채널·편집 보호·390 카드; DB 읽기전용 교차검증, 시작 시 라이브러리 Rina/Blazer만 멱등 삽입)
scripts/smoke/agent-misc.mjs   # 에이전트 기타 도구 스모크 (agent.mjs와 같은 준비, 실제 쓰기, 같은 데이터로 재실행 가능; fake-llm 범용 시나리오 `[[s:call]]` = `POST /__control {vars: {tool, args}}`의 도구 1회 호출 후 "done": update_project 설명 + ↶, 팩 만들기·이름 변경·이동(레일 실시간, ↶)·빈 팩 삭제 카드, 참조 이미지(Refs 탭 Precise: 갤러리에서 추가 = cost 카드, 켬/끔·강도 실시간 + ↶, 순서, 삭제 = 되돌릴 수 없음 카드), record_match + ↶, 번들 종류·태그(열린 편집기 실시간 + ↶), 그림체 복제(/styles 목록), 북마크(/tags: 만들기·이미지 추가·삭제 카드 + ↶로 복원), Quick 장수(`[data-quick-count]`) + ↶; DB 읽기전용 교차검증)
scripts/smoke/agent-parts.mjs  # 에이전트 파츠·로라 도구 스모크 (agent.mjs와 같은 준비, `[[s:call]]`, 실제 쓰기, 같은 데이터로 재실행 가능; 시작 시 `comfy_dir` = 헤더만 있는 로라 파일 임시 폴더, `comfy_url` = 안 쓰는 포트(`NO_COMFY_PORT`, 기본 8238)를 DB에 씀: 라이브러리 캐릭터·아이템·변수 생성, 변수 이름 변경(상세 실시간 + ↶), 축 순서·값 이름·값 삭제 카드, 하위 부위(Axes 탭), 코디 변수 값, 슬롯 파츠(Chars 탭 실시간)·vars 유지, get_current_screen 선택 캐릭터·names, 씬 파츠·씬 로라, parameters의 loras 거부, 아이템 삭제 카드 + ↶ 재생성·슬롯 재연결, 분리 + /undo, update_lora(/loras 실시간 + ↶), Quick 캐릭터 추가(파츠)·vars 유지·복제 + ↶; DB 읽기전용 교차검증)
scripts/smoke/fixtures/comfy/  # 가짜 ComfyUI 폴더 (`ComfyUI/main.py`, `custom_nodes/`, `user/default/workflows/{정상,87없음,저장필요,없는값}.json` — 정상 = 확장이 저장한 실제 파일)
scripts/comfy-test-instance.mjs # 실제 ComfyUI 테스트 인스턴스 `start|stop|restart|status` (포트 8189, `--cpu`, 임시 user/custom_nodes/output/temp/input, 기본은 87 노드만 로드; 8188 거부, PID로만 종료)
scripts/comfy-nodes-check.mjs  # 노드 묶음 검사 (fingerprint 벡터 + 8189 인스턴스 실행 검사, `--ui`면 저장 훅까지)
comfy-nodes/ComfyUI-87studio/  # ComfyUI 노드 묶음 (Studio87Input/Studio87Output/Studio87Lora/Studio87Reference + web/ 저장 훅·fingerprint, 버전 3)
scripts/demo/                  # 데모 데이터: seed.mjs(가짜 데이터 생성, `--out demo*` 지정 가능), start-demo.bat(빌드 결과를 ./demo 데이터로 :3001에 NAI_MOCK=1로 실행). `npm run demo`, `npm run demo:seed`
LICENSE                        # GPL-3.0
THIRD_PARTY_NOTICES.md         # NAIA2.0 (DNT-LAB, GPL-3.0) 출처·커밋 SHA·변환 내용
scripts/build-ko-tags.mjs      # 메인테이너용: NAIA2.0 KR_tags.parquet + overrides + 그룹 매핑 → naia-ko-v<N>.db (hyparquet, `--src`/`--danbooru`/`--out`). HF 데이터셋에 업로드 후 `data-manifest.json` 갱신(선택 데이터 절)
```

## 핵심 개념

### Project (프로젝트)

- 하나의 이미지 생성 단위 (씬)
- general_prompt, negative_prompt, 생성 파라미터(steps, cfg, sampler, model 등)를 가짐
- 프롬프트에 `@{slot:name}` 형식의 플레이스홀더를 배치하여 씬별 가변 값을 삽입
- 하나의 프로젝트에 여러 캐릭터(슬롯)가 존재할 수 있음 (한 이미지에 모두 포함되는 캐릭터들)
- 대표 썸네일 이미지 설정 가능 (thumbnailImageId)

### Character (캐릭터)

- 프로젝트 내 NAI 캐릭터 프롬프트 슬롯
- 각 캐릭터는 독립적인 char_prompt와 char_negative(캐릭터별 네거티브 프롬프트)를 가짐
- `@{slot:name}` 사용 가능
- slot_index로 순서 관리

### Scene Pack (씬 팩)

- 포즈/제스처 프리셋의 묶음 (글로벌 템플릿)
- 예: "기본 감정 세트" = { 웃음, 슬픔, 안녕, 화남 }

### Scene (씬)

- 씬 팩 내 개별 포즈/제스처 정의
- 각 플레이스홀더에 들어갈 기본값을 JSON으로 보유
- 예: "웃음" → { "expression": "smiling, happy", "background": "warm gradient" }

### 스냅샷 시스템

- 글로벌 씬 팩을 프로젝트에 할당하면 해당 시점의 내용이 복사됨 (project_scene_packs → project_scenes)
- 스냅샷 이후 독립적으로 편집 가능
- **프로젝트 씬 팩 관리** (워크스페이스): 새 팩 만들기(레일 ⋯ / 씬 추가 팝오버의 "New pack…"), 팩 헤더 메뉴(⋯ 호버·우클릭, 터치는 항상 표시)에서 이름 변경(인라인)·위/아래 이동·템플릿으로 저장·삭제(씬/이미지 수 확인 + "디스크에서 이미지 파일도 삭제" 체크박스 기본 해제), 씬 메뉴 "Move to pack ▸"(선택 헤더 ⋯에도 일괄 이동) — 대상 팩 끝에 추가, 이름 충돌은 " (2)" 접미사 + 토스트에 변경 수 표시, 씬 위/아래 이동(정렬이 Default일 때만). 빈 팩도 그룹으로 표시("Add scene" 행). 마지막 씬을 삭제/이동해도 팩은 유지됨. 팩 순서가 레일/보드/팔레트/생성 순서를 결정
- 글로벌 씬 팩 원본이 변경되어도 기존 할당에 영향 없음
- 같은 글로벌 씬 팩을 다시 할당하면 **새로운 project_scene_pack + project_scenes**가 생성됨 (덮어쓰기가 아닌 추가)
- source_scene_id로 원본 추적 (글로벌 씬 삭제 시 SET NULL)
- 프로젝트 씬에 대표 썸네일 이미지 설정 가능 (thumbnailImageId)

### Character Scene Override (캐릭터별 씬 오버라이드)

- 같은 씬이라도 캐릭터마다 다른 플레이스홀더 값을 가질 수 있음
- project_scenes.placeholders → general_prompt용
- character_scene_overrides.placeholders → 해당 캐릭터의 char_prompt용
- character_scene_overrides.position → 해당 씬에서 캐릭터 위치 오버라이드 (아래 "캐릭터 위치")
- **씬별 등장 캐릭터** (마이그레이션 0022): `characters.appearance`(`'all'` 기본 = 모든 씬 / `'selected'` = 씬에서 켠 곳만) + `character_scene_overrides.presence`(NULL = 기본 따름 | `'on'` | `'off'` | `'replace'`), `replace_prompt`, `replace_negative`. 순수 로직 `src/lib/scene-characters.ts`(`effectivePresence`, `countAppearances`, `applyBulkPresence`, 테스트 있음)
  - **Off**(또는 기본이 Off) = 캐릭터를 이미지에서 완전히 뺌(캡션·위치 계산 모두 제외). 등장 캐릭터가 0명인 씬도 유효(general 프롬프트만)
  - **Replace** = 이 씬에서만 캐릭터 프롬프트/네거티브/파츠(연결 캐릭터·의상·`@{char}`) 대신 `replace_prompt`/`replace_negative`를 사용. 번들·`@{slot:…}`(그 캐릭터의 씬 오버라이드 값)는 일반 프롬프트처럼 치환, 위치 설정(기본+씬 오버라이드)은 그대로 적용, 라이브러리 링크는 기록 안 함
  - `synthesizePrompts`가 Off 캐릭터를 `characterPrompts`에서 제외하고 Replace는 위 규칙으로 합성 → 생성/큐/메타데이터/갤러리 링크는 변경 없이 그 결과를 따름
  - UI: Chars 탭 "Appears in"(All scenes / Only selected scenes + "N개 씬에 등장" 힌트), SceneView "Characters in this scene"(`scene-characters-section.tsx`: 캐릭터별 Default·On·Off·Replace, Default는 "Default · On/Off" 표시, Replace는 프롬프트 에디터 + 접이식 네거티브, 800ms 디바운스 저장 + pending-saves flush), Off 캐릭터는 플레이스홀더/위치 섹션에서 숨김·Replace는 Parts 숨김, 선택 헤더 ⋯ "Characters…"(`bulk-characters-dialog.tsx`: 변경 없음/기본/On/Off, 한 트랜잭션 `bulkSetCharacterPresence`). 씬 복제/씬 추가 "현재 씬 값 복사"/캐릭터 복제/프로젝트 복제는 새 컬럼도 복사

### 캐릭터 위치 (Character Positions)

- 스펙: `{ mode: 'ai'|'random'|'fixed', x?, y? }` (x/y 0–1 정규화, 좌상단 원점, 소수 3자리). 씬 오버라이드는 `inherit` 추가 (= 캐릭터 기본값 사용). 기본 = `ai` (기존 동작과 동일)
- 저장: `characters.position`(기본값, NULL=ai), `character_scene_overrides.position`(NULL=inherit). Quick Generate는 로컬 상태(`87studio-quick-generate`)의 `characters[].position`
- 순수 모듈 `src/lib/character-positions.ts` (`resolveCharacterPositions`, `applyOverride`, `positionCanvas` 등, 테스트 있음)
  - 전부 ai → `use_coords:false`, centers 모두 0.5/0.5 (기존 페이로드와 동일)
  - 그 외 → `use_coords:true`: fixed는 x/y 그대로, random은 [0.1,0.9] 균등 + 기존 점과 거리 ≥0.2 (최대 5회 재시도), ai는 중앙→좌→우→상→하→모서리 링에서 첫 빈 자리
- 합성: `synthesizePrompts`가 기본값+씬 오버라이드를 합쳐 `characterPrompts[].position`에 저장 (job의 resolved_prompts). 생성 루프(`generation.ts`)가 **이미지마다** 해석하여 `generateImage(..., positions)`에 전달 → `nai-characters.ts`가 `use_coords`(최상위 + `v4_prompt`), `char_captions[].centers`(positive/negative 동일), `characterPrompts[].center`를 채움. V3 모델은 건너뜀
- 실제 사용된 `{useCoords, centers}`는 이미지 metadata의 `characterPositions`에 저장되고 이미지 상세에 표시
- UI: Chars 탭 "Position"(AI/Random/Fixed + 피커), SceneView "Character positions" 섹션(Default/AI/Random/Fixed, 공용 피커, Snap to grid `87studio-position-snap`), 씬 선택 헤더 "Character positions..." 일괄 적용, 메타데이터 임포트(use_coords true → Fixed)

### 토너먼트 (이상형 월드컵)

- 같은 씬에서 생성된 이미지들을 1:1 비교하여 랭킹 매김
- 결과: left, right, both_win, both_lose
- 이미지별 tournament_wins / tournament_losses 집계
- tournament_matches 테이블에 대전 기록 저장

### 캐릭터 파츠 (Character Parts, `/characters`)

- 스펙: `docs/superpowers/specs/2026-10-30-character-parts-design.md`
- 글로벌 라이브러리: 캐릭터 · 의상 아이템 · 코디(아이템 묶음) · 축. 캐릭터/아이템 = 조각(fragment) 목록, 각 조각은 조건 `{축id: [허용 값id]}`(비면 항상). 아이템은 아이템 조건(모든 조각에 공통)도 가짐
- 축: 글로벌(View: Front·Side·Back, Framing: Full body·Upper body·Face 시드, 편집 가능) + 로컬(캐릭터/아이템 소유, 예: Zipper). **첫 값이 기본값**. 값 삭제로 허용 목록이 비면 그 조각은 "절대 포함 안 됨"(경고 칩), 축 삭제 시 조건 키 제거
- 프로젝트 캐릭터 슬롯: `library_character_id`(실시간 연결), 기본 의상 `outfit_item_ids`, 로컬 축 기본값 `axis_values`. **분리**(`detachCharacterSlot`) = 프로젝트 전용 복사본(`project_id` 설정, 글로벌 목록에 안 보임)으로 프로젝트 전체 재연결
- 씬: `project_scenes.axis_values`(글로벌 축), 캐릭터별 `character_scene_overrides.axis_values` / `outfit_item_ids`(null = 기본 의상). 글로벌 씬 템플릿 `scenes.axis_values`는 적용 시 스냅샷 복사
- **가림(occlusion)**: 부위(`library_areas`, Axes 탭 "Body areas", 시드 Top·Bottom·Outerwear·Shoes·Headwear·Accessory·Hair(0032)) + 아이템 `area_ids` / `cover_rules`(`{conditions, areaIds}`). 의상 순서 = 안→밖. 바깥(뒤쪽) 아이템의 통과한 규칙이 안쪽 아이템의 **모든** 부위를 가리면 숨김. 아이템 조건 미통과 아이템은 가리지 않음, 숨겨진 겉옷도 가림. 축 삭제 시 그 축을 쓰던 가림 규칙은 삭제. 씬 Parts에 "가려짐" 배지
- **이미지 기록**: 생성 이미지마다 `image_axis_values`(글로벌 축), `image_library_links`(연결 캐릭터 + 실제로 조각이 들어간 아이템). 이전 이미지는 기록 없음. 갤러리 `?axis=<axisId>:<valueId>,…`, `?libraryCharacter=`, `?outfitItem=` 필터(내보내기에도 적용). 라이브러리 상세 "Images (N)" + 썸네일 지정/초기화(자동 = 최신 연결 이미지)
- `@{char}` / `@{outfit}` / `@{hair}` 토큰은 워크스페이스·Quick 캐릭터 프롬프트 에디터에서만 자동완성·유효 처리 (`partsTokens` prop; 라이브러리 캐릭터 조각은 `@{hair}`만)
- **중첩 부위 + 조각 부위**: `library_areas.parent_id`(한 단계만, 시드 Neck·Chest·Arms ⊂ Top). 부모를 가리면 자식도 가려짐(반대는 아님). `fragments.area_ids`(의상 조각만, 비면 아이템 부위 상속) — 조각의 유효 부위가 모두 가려지면 그 조각만 숨김. 아이템은 맞는 조각이 모두 숨겨졌을 때만 "가려짐", 일부면 "일부 가려짐"(툴팁에 조각 — 가린 아이템). 부위 삭제 시 자식은 최상위로
- **의상 변수**: `outfit_items.variables` `[{name, default}]`, 조각 텍스트의 `@{var:name}`(캐릭터 조각에서는 제거). 의상 목록은 **엔트리** `[{id, vars?}]`(`characters.outfit_item_ids`, `character_scene_overrides.outfit_item_ids`, `outfit_presets.item_ids`). 값 = 엔트리 값 → 아이템 기본값 → ''. 합성 안에서 번들/슬롯보다 먼저 치환. 이름 변경 시 조각 토큰과 저장된 엔트리 값 키도 함께 변경. 프롬프트 에디터: `@{var:…}` 하이라이트·자동완성·미지정 변수 경고(`var-ref.ts`, `varNames` prop)
- **코디 ↔ 이미지**: `image_library_links` kind `'preset'` — 생성 시 캐릭터의 유효 의상(가림 전)이 코디와 아이템 순서·변수 값(기본값 해석 후)까지 같으면 연결. `outfit_presets.thumbnail_image_id`, 갤러리 `?outfitPreset=`(내보내기 포함), 오버레이 `detailPreset`
- **비어 있음 표시**: 아이템이 의상에 있고 완전히 가려지지 않았는데 현재 축 값에서 조각이 하나도 안 나오면(아이템 조건 불통과 / 맞는 조각 없음 / 내용이 빈 조각만) "비어 있음". `composeParts`가 `emptyItemIds` 반환, `summarizeEmptyItems`가 "가려지지 않은 아이템이 전부 비면 의상 전체 비어 있음 한 줄"로 합침. `synthesizePrompts` 슬롯 결과에 `emptyItemIds`/`charEmpty`(연결 캐릭터 조각 없음) 추가(생성 동작 무변화). 씬 Parts: 칩에 회색 점선 "Empty" 배지(`EmptyBadge`, 툴팁에 씬 축 값) + 최종 프롬프트 위 안내 줄(`parts-empty-info`). 라이브러리 상세: 조합 확인 그리드(`combination-grid.tsx`, 조건이 참조하는 전역 축 1개 = 한 줄, 2개 이상 = 첫 축 행 × 둘째 축 열, 칸 클릭 = 미리보기 선택, 현재 칸 강조) + 빈 미리보기 문구에 선택 값 표시
- **Quick Generate 파츠**: 로컬 캐릭터(localStorage)가 `libraryCharacterId`(실시간 연결)·`outfit`(엔트리 `[{id, vars?}]`)·`axisValues`(로컬 축)를 가질 수 있고, 글로벌 축(View·Framing…)은 상태의 `globalAxisValues`(모든 캐릭터 공통, Chars 탭 상단 `AxisSegmented`, 파츠 캐릭터가 있을 때만 표시). 분리(detach) 없음. 삭제된 라이브러리 캐릭터/아이템은 "연결 끊김" 표시 + 합성에서 무시. 합성은 서버 `composeQuickPrompts`(`prompt.ts`, 워크스페이스와 같은 `composeSlotParts` 공유, 글로벌 라이브러리만) — 생성 시 `createQuickGenerationJob`, 미리보기 `previewQuickPrompts`. 이미지 기록(`image_axis_values`/`image_library_links` 캐릭터·아이템·글로벌 코디)은 워크스페이스와 같은 경로. UI는 `CharacterPartsView`(`character-parts-panel.tsx`, 저장 방식과 무관)를 워크스페이스(`CharacterPartsPanel`, DB 저장)와 공유하고 `quick-characters-tab.tsx`가 최종 프롬프트 미리보기 + Covered/Partly covered/Empty 배지(결정된 헤어 포함)를 붙임. 순수 로직 `src/lib/quick-parts.ts`
- **헤어** (스펙 `docs/superpowers/specs/2026-12-21-hair-parts-design.md`, 마이그레이션 0032): 헤어 = 의상 아이템의 종류 `outfit_items.kind` `'outfit'|'hair'`(만들 때 고정, 변경 API 없음, 기존 데이터 변환 없음). 헤어 아이템은 가림 규칙 없음(서버가 `cover_rules = []` 강제), 새 헤어의 기본 부위 = 시드 "Hair"(0032가 이름이 없을 때만 추가). 컬럼: `library_characters.default_hair`(엔트리 `{id, vars?}`, NULL = 없음), `character_scene_overrides.hair`(NULL = 따름 | 엔트리 | `"none"`). 의상 목록(슬롯·씬·코디·Quick `outfit`)의 헤어는 배열 **맨 앞** 엔트리로 저장, 여럿이면 첫 번째만 헤어(나머지 헤어는 버림 — 헤어로도 의상으로도 안 씀)
  - **결정 순서** (캐릭터당 0~1개, 순수 `src/lib/hair.ts` `resolveHair`, 테스트 있음): 씬 직접(`"none"` 포함) > 씬 의상 목록 안 헤어 > 슬롯 기본 의상 안 헤어 > 라이브러리 캐릭터 `default_hair`. 씬 의상에 헤어가 없으면 기본 의상 헤어로 내려감(옷만 바꿔도 헤어 유지). 삭제된 아이템 id는 건너뜀. Off = 헤어 없음, Replace = replace 프롬프트(헤어 없음). Quick은 씬 단계 없음
  - **합성**: 헤어는 가림 계산에서 가장 안쪽 아이템(후드 등이 Hair 부위를 가리면 숨김, Empty/가려짐/일부 가려짐 동일). 결과 `char`·`hair`·`outfit` 세 덩어리(`outfit`엔 헤어 없음). 배치(`applyParts`): 캐릭터 조각 안 `@{hair}` > 슬롯 프롬프트 안 `@{hair}` > 없으면 char 끝(`char, hair`), char가 비면 헤어가 char 자리 → 토큰 없으면 `char, hair, outfit, 자유 프롬프트`. 헤어가 없으면 `@{hair}`는 구분자째 제거. 헤어 설정이 하나도 없으면 프롬프트는 문자 단위로 그대로. `@{hair}`는 슬롯 캐릭터 프롬프트(워크스페이스·Quick)와 라이브러리 캐릭터 조각 에디터에서 하이라이트·자동완성(`partsTokens: true | 'hair'`)
  - **기록**: `ResolvedPrompts.characterPrompts[].hairEntry`/`hairSource`(`scene|scene-outfit|slot-outfit|character|none`), `outfitEntries`엔 헤어 없음. 조각이 들어간 헤어는 `image_library_links` kind `'item'`(헤어 상세 Images(N), 갤러리 `?outfitItem=` 칩 "Hair: 이름"). 코디 판정(`presetMatchesOutfit`): 코디의 의상 부분이 유효 의상과 같고, 코디에 헤어가 있으면 결정된 헤어(id + 변수 값)도 같아야 연결(헤어 없는 코디는 헤어 무관). 이미지 상세 "Hair" 줄(출처 포함, `data-linked-hair`)
  - **UI**: `/characters` 상단 탭 4개 — 캐릭터 · 코디 · 의상 · **헤어**(`?tab=characters|presets|outfits|hair`), 전역 축과 부위 규칙은 헤더의 규칙 설정 버튼(`LibraryRulesDialog`, `components/library/rules-dialog.tsx`; `?tab=axes` 딥링크 시 규칙 다이얼로그 열림)으로 분리. 의상 탭은 최상위 부위 필터 드롭다운(`itemMatchesTopArea`, `src/lib/preset-match.ts`) 지원. 헤어 상세 = 의상 상세에서 가림 섹션만 숨김, 의상 탭·의상 ＋ 선택기에는 헤어가 안 보임. 라이브러리 캐릭터 상세 "기본 헤어"(`default-hair-field.tsx`, 미리보기·조합 그리드에 포함). `OutfitItemsEditor` = 헤어 줄(`HairPicker`, `components/parts/hair-picker.tsx`, 하나만, 빈 줄은 문맥별 회색 안내: 슬롯 "캐릭터 기본: 이름"/"헤어 없음", 씬 "기본 의상의 헤어 / 캐릭터 기본 헤어", 코디 "헤어 없음 — 캐릭터 헤어 유지") + 의상 줄, 코디 불러오기/저장은 헤어 포함(`PresetPickerPopover`, `components/parts/preset-picker-popover.tsx`, `findMatchingPreset`) — 헤어 없는 코디를 불러오면 지금 헤어는 유지(`replaceOutfitKeepHair`), 헤어 있는 코디는 헤어도 교체. Chars 탭 로컬 축은 실제로 쓰이는 헤어(의상 목록 헤어, 없으면 캐릭터 기본 헤어)의 축만. 씬 Parts(펼친 캐릭터 안) `scene-hair-row.tsx` "Hair: 이름 · 출처" + [바꾸기 ▾](따름 · 헤어 없음 · 헤어 목록), 씬 지정이면 "이 씬만" 배지 + "따름으로 되돌리기", 배지는 의상 칩과 같음. 씬 의상 "이 씬만 바꾸기"는 슬롯 의상을 **헤어 빼고** 복사(헤어는 계속 슬롯/캐릭터를 따름), 씬에서 코디 불러오기는 헤어 포함(→ 씬 의상, 헤어 없는 코디면 씬 의상에 있던 헤어 유지). 씬 Parts 저장은 그사이 삭제된 헤어를 따름(NULL)으로 저장(막지 않음). 씬 일괄 헤어·씬 템플릿 헤어 없음
  - 복사/정리: 씬 복제·"현재 씬 값 복사"·프로젝트/캐릭터 복제는 `hair`, 라이브러리 캐릭터 복제·분리는 `default_hair` 복사. 헤어 아이템 삭제 = 기본 헤어·씬 헤어·의상/코디 엔트리에서 제거(삭제 확인 문구에 기본 헤어로 쓰는 라이브러리 캐릭터 수·헤어로 고른 씬 수, 그 캐릭터에 연결된 슬롯도 사용 중으로 셈 — `getLibraryUsage`의 `characters`/`scenes`), 연결 해제 + 빈 기본 의상이면 씬 의상과 함께 씬 헤어도 비움(에이전트는 기록·되돌리기), 변수 이름 변경은 기본 헤어·씬 헤어 값 키도 변경(`renameItemVariable`). 에이전트: `create_outfit_item` `kind`, 라이브러리 캐릭터 `defaultHair`, `set_character_scene_parts` `hair`(엔트리 | `"none"` | `"default"`), outfit 인자에 헤어 2개면 오류·1개는 맨 앞으로, 헤어 없는 outfit 목록은 지금 헤어 유지(슬롯·Quick = 그 의상의 헤어, 씬 = 그 씬 의상의 헤어; 코디 `items`는 그대로 교체), `create_character`/`update_character`/`quick_add_character`/`quick_update_character`의 `hair`(엔트리 | null = 의상 목록에서 헤어 제거, outfit 뒤에 적용), 읽기·화면 보고·`preview_prompts`에 결정된 헤어와 출처(Off/Replace 캐릭터는 헤어 없음 = null)
  - 선택자(스모크): `data-hair-picker`/`-section`/`-row`+`data-hair-id`/`-change`/`-remove`/`-empty`/`-hint`/`-popover`/`-option=<id>`, `data-default-hair`, 씬 `data-scene-hair="follow|scene"`·`-name`·`-source=<출처>`·`-own`·`-reset`·`-change`·`-popover`·`-follow`·`-none`, 이미지 상세 `data-linked-hair=<id>` + `data-hair-source`
- 순수 로직 `src/lib/character-parts.ts`·`src/lib/hair.ts`(테스트 있음), 서버 `src/server/functions/library.ts`, `src/server/services/parts.ts`, UI `src/components/library/`, `src/components/parts/`(AxisSegmented, OutfitItemsEditor, HairPicker), 워크스페이스 `character-parts-panel.tsx`, `scene-parts-section.tsx`(Parts 섹션 + 최종 프롬프트 미리보기), `scene-axes-dialog.tsx`(선택 모드 일괄 View/Framing)

### Prompt Bundle (프롬프트 번들)

- 재사용 가능한 프롬프트 스니펫 라이브러리
- `@{bundle:name}` 구문으로 프롬프트 내에서 참조
- 번들 태그로 분류/정리 가능
- 생성된 이미지와 연결 (image_bundles 테이블)
- 에디터에서 자동완성, 하이라이팅, 호버 툴팁 지원
- 대표 썸네일 이미지 설정 가능
- **와일드카드 번들** (스펙: `docs/superpowers/specs/2026-10-31-wildcard-bundles.md`): 에디터의 Wildcard 스위치로 `kind='wildcard'` — 비어 있지 않은 각 줄(`#` 주석 제외)이 옵션 하나(줄 전체가 하나, 쉼표 태그 가능), 줄이 `@{bundle:x}` 하나면 그 텍스트 번들 내용으로 한 단계 치환(옵션 안 와일드카드는 빈 문자열, `@{slot:}`은 유효). 기본 모드 `wildcard_mode` random|sequential(Segmented), 사용처 재정의 `@{bundle:x:random}` / `:seq`(`:sequential`), 고정 옵션 `@{bundle:x:<옵션 이름>}`(번호 선택 없음; 참조 줄의 이름 = 참조한 번들 이름; 못 찾으면 빈 문자열 + invalid-ref 경고). 우선순위: 정확한 번들 이름 > 모드 키워드 > 옵션 이름. "Add bundle" 버튼(Popover+Command)이 텍스트 번들을 `@{bundle:name}` 줄로 추가
  - 합성(`BundleResolver`)은 프롬프트에 `@{wc:N}` 마커를 남기고 옵션 목록을 `ResolvedPrompts.wildcards`에 저장(와일드카드 선택이 번들/슬롯 치환보다 먼저). **선택은 `generation.ts` 루프에서 이미지마다**(sequential = 루프 인덱스 `i` % 개수 → 재시작 복구 유지, 여러 sequential은 함께 진행). 이미지 metadata는 선택이 반영된 최종 `prompts` + `wildcards: [{bundle, mode(random|sequential|fixed), option, index}]`(promptTag 필터가 선택 결과에 일치), `image_bundles`는 와일드카드 번들만 연결. 미리보기/큐 프롬프트 보기는 `{a | b | c}` / `{seq: a | b | c}`
  - 에디터: 와일드카드 참조는 보라 점선 하이라이트, 알 수 없는 번들/옵션은 invalid-ref 경고, 호버에 타입·모드·옵션 목록, 자동완성 `wildcard · n options` 및 `bundle:name:` 뒤 `random`/`seq`/옵션 이름. 목록 행에 옵션 수 배지
  - 순수 로직 `src/lib/wildcard.ts`(테스트 있음), 스모크 `scripts/smoke/wildcard.mjs`
- **인라인 와일드카드 `||a|b|c||`** (스펙 `docs/superpowers/specs/2026-12-21-inline-wildcard-design.md`): 와일드카드 문법 통일 = 긴 목록은 와일드카드 번들, 짧은 선택은 인라인(NovelAI Prompt Randomizer 모양). `||`로 열고 다음 `||`로 닫음, 안을 `|`로 나눈 것이 옵션(trim, 빈 옵션 허용 — `||1.5::|0.5::||rain::` 같은 랜덤 강조 가능, `||a||` = 옵션 1개), 중첩 없음, 짝 없는 `||`·단일 `|`(NAI 섞기)는 그대로. 모드는 무작위만(순서대로/고정은 번들 사용)
  - 어디서나: 일반/네거티브·캐릭터 프롬프트/네거티브·Replace·씬 플레이스홀더/캐릭터 오버라이드 값(씬 템플릿·SD Studio 가져오기 값 포함)·파츠 조각·텍스트 번들 내용·와일드카드 번들 옵션 줄 안·Quick·그림체 프롬프트/네거티브. `BundleResolver.resolve`가 번들·슬롯 치환 **후** 결과의 인라인을 `@{wc:N}` 마커 + `wildcards` 항목 `{inline: true, bundle: '', mode: 'random', options}`(bundleId 없음)로 바꿈 → 옵션은 이미 치환된 글
  - 생성 루프: `pickWildcards` → `applyWildcardPicks`가 옵션 안 마커까지 반복 치환(`renderMarkers`, 깊이 8, 남은 마커는 빈 문자열), 그림체를 넣은 뒤 한 번 더(그림체 글 안 인라인). 보낸 프롬프트에 `||`·`@{wc:` 없음, ComfyUI는 그 뒤 `naiToSd`. metadata `wildcards`는 실제로 이미지에 들어간 픽만 렌더 순서로(`usedPicks`; 고르지 않은 번들 옵션 줄 안 인라인은 빠짐), 인라인 픽 = `{bundle: '', mode: 'random', option, index, inline: true, options}`, 번들 픽의 option은 안쪽 픽이 반영된 글. `image_bundles` 연결 없음
  - 미리보기/큐 프롬프트 보기·에이전트 preview = `{a | b}`(클라이언트 `resolveBundlesPreview`도). 이미지 상세 와일드카드 목록에 `선택지 (a | b | c) → b` 줄(`data-linked-wildcard-inline`, 옵션 목록은 말줄임 + 툴팁). 에디터: 보라 점선 하이라이트(`[data-inline-choice]`), 호버 "선택지 n개 · 이미지마다 무작위" + 옵션 목록(`[data-inline-choice-tooltip]`)
  - SD 붙여넣기 변환 `{a|b|c}`(Dynamic Prompts) → `||a|b|c||`, SD Studio 가져오기 다중 슬롯 "와일드카드" = 같은 문법(1씬 유지 · 이미지마다 하나 뽑기)
- 번들 종류는 `Text · Wildcard`만 (그림체는 번들이 아님 — 아래 "그림체 (Styles)")

### 그림체 (Styles, `/styles`)

- 스펙: `docs/superpowers/specs/2026-12-20-styles-split-design.md`, 계획 `docs/superpowers/plans/2026-12-20-styles-split.md` (gitignored). 옛 그림체 번들 스펙 `2026-11-01-style-bundles-design.md`는 설정 따르기·네거티브 규칙만 유효
- 그림체 하나 = **엔진 하나**(`styles.engine` `'nai'|'comfyui'`, 마이그레이션 0030; 두 엔진에 같이 쓰는 그림체는 없음) + 프롬프트 + 네거티브 + 설정(`params` JSON StyleParams `{width,height,steps,scale,cfgRescale,sampler,scheduler,comfySampler,comfyScheduler}` — NovelAI 그림체는 `sampler`/`scheduler`(NovelAI 이름)만, ComfyUI 그림체는 `comfySampler`/`comfyScheduler`(KSampler 이름)만 저장(`paramsForEngine`/`samplerKeysFor`, 서버 `styleValuesFor`가 저장 때마다 정리), 모델은 안 담음) + 로라(`LoraEntry[]`, ComfyUI 그림체만 — NovelAI 그림체는 항상 `[]`) + 썸네일(지정 이미지 → 업로드 미리보기 `data/style-previews/<id>.webp`(`/api/style-previews/`) → 아이콘). 테이블 `styles`, 이미지 연결 `image_styles`
- **화면** (사이드바 Library, 번들 아래, `MasterDetail` `87studio-master-detail:styles`, `?style=<id>`): 목록 = 검색 + 엔진 필터(두 엔진 그림체가 모두 있을 때 All/NovelAI/ComfyUI) + ＋ New, ＋ New = Popover "어느 엔진용 그림체인가요?"(NovelAI / ComfyUI 두 버튼, 클릭 한 번 더), 행 = 썸네일·이름 + 엔진 배지(`engine-badge.tsx`)·요약(`832×1216 · 28 steps · 로라 2`, 그 그림체 엔진의 샘플러 이름만)·이미지 수. 상세(`style-detail.tsx`) = 이름(인라인, 중복은 인라인 오류) · 엔진(Segmented NovelAI | ComfyUI; 다른 엔진이 못 쓰는 값(샘플러·스케줄러, NovelAI로 바꿀 때 로라)이 있으면 확인 대화상자에 지울 항목을 보여 주고 지움(`engineSwitchLosses`), 없으면 바로 바꿈) · 프롬프트(공용 에디터 + 헤더) · 네거티브(접이식, 비면 접힘) · 설정(`components/bundles/style-settings-form.tsx`, 항목 ✕ = 비움 → 프로젝트 값; 샘플러·스케줄러는 그림체 엔진의 한 줄만 — NovelAI = NAI 목록, ComfyUI = Params와 같은 `useComfySamplers` KSampler 목록(저장된 값은 목록에 없어도 표시, 목록을 모르면 안내 한 줄)) · 로라(`LoraListEditor` section `style`, ComfyUI 그림체만 표시) · "이 그림체를 쓴 이미지 (N)"(핀 = 썸네일, "갤러리에서 보기" → `/gallery?style=<id>`) · ⋯ 복제(`이름 (Copy)`)/삭제(확인; 쓰는 프로젝트 n개 / 씬 n개 안내 → 그 선택에서 제거, single이면 none; 대기 작업은 사본으로 그대로 생성; 미리보기 파일 삭제). 800ms 디바운스 자동 저장 + 전환/닫기 시 flush
- **선택** `StyleChoice = {mode: 'none'|'single'|'multi', ids, pick: 'random'|'sequential'}` (`src/lib/styles.ts`, 잘못된 값 = none, single은 ids 1개). 공용 `StyleChoicePicker`: 없음 / 하나(Select + ↗ 상세) / 여러 개(칩 + ＋ Popover(Command), 순서 = 추가 순서, 랜덤 / 순서대로). 고르기 전 하나·여러 개는 화면에만(저장은 none)
  - **엔진별**: 선택기(`engine` prop 필수)는 지금 엔진의 그림체만 보여 줌(`stylesForEngine`; Params = Params 엔진, 씬 줄·일괄 = 프로젝트 엔진). 이미 고른 다른 엔진 그림체는 선택에 남지만 흐린 주황 "다른 엔진용 — 적용 안 됨"(`otherEngineIds`; 하나 = Select 아래 안내 줄, 여러 개 = 점선 칩), 생성에서는 건너뜀(Generate는 막지 않음). Params의 따르기 스위치·로라 표시는 엔진이 맞는 그림체만 셈
  - Prompt 탭 상단 그림체 바(`EditorStyleBar`, `components/styles/editor-style-bar.tsx`, `[data-editor-style-bar]`): 워크스페이스·Quick Generate의 Prompt 탭 맨 위에 1줄로 현재 그림체를 표시하고 Popover로 바로 `StyleChoicePicker` 열기(Params 탭 전환 없이 변경)
  - Params(워크스페이스·Quick 공용 `ParameterForm`, 엔진 바로 아래 `data-style-section`): `parameters.style`(none = 키 삭제; Quick은 로컬 상태). "그림체 값 따르기" 스위치(`parameters.styleFollow`, 없는 키 = true)는 고른 그림체 기준: 하나 = `Style · 값`, 여러 개 = `Style · per image`, 켜진 항목은 컨트롤 흐림. ComfyUI 엔진이면 고른 그림체의 로라를 로라 목록 아래 읽기 전용 흐린 줄로 표시(`data-style-loras`, 그림체마다 묶음 `data-style-loras-group=<id>` + 라벨 "그림체 · 이름"(→ `/styles`), 여러 개면 "이미지마다 뽑힌 그림체 하나의 로라만 들어가요"), NovelAI면 숨김
  - 씬(SceneView 상단 `SceneContextBar` 그림체 Popover): `프로젝트 따름 · <요약>` 또는 씬 값 + 강조 표시, Popover에서 `StyleChoicePicker` + "프로젝트 따름으로 되돌리기". 저장 `project_scenes.style`(JSON, NULL = 따름; `updateSceneStyle`, 디바운스). 선택 헤더 ⋯ "그림체…"(`bulk-style-dialog.tsx`: 프로젝트 따름 / 지정, 한 트랜잭션 `bulkSetSceneStyle`). 씬 복제·"현재 씬 값 복사"·프로젝트 복제는 복사, 씬 템플릿에는 없음, 레일/보드 카드 표시 없음
- **생성** (이미지마다): 유효 선택 = 씬 값 ?? 프로젝트 값(Quick은 parameters). Generate 시 `synthesizePrompts`/`composeQuickPrompts`가 그림체들을 **사본** `ResolvedPrompts.styleChoice = {pick: single|random|sequential, styles: StyleSnapshot[]}`(삭제된 id 제외, 사본마다 `engine`; `snapshotForEngine`으로 작업 엔진과 다른 그림체는 빼고, 남는 게 없으면 그림체 없음 — 생성 루프도 한 번 더 거름)로 job에 저장 → 이후 그림체를 고쳐도 대기 작업은 그대로, Retry도 사본 유지. 생성 루프 `resolveStyleForImage`: single = 그것, random = 무작위, sequential = 작업 안 이미지 인덱스 `i % n`(재시작 복구 유지). 적용: 프롬프트를 일반 프롬프트 **맨 앞**에(`prependStylePrompt`, 빈 조각 정리), 네거티브는 최종 네거티브 뒤 `, 그림체 네거티브`(`appendStyleNegative`), 설정은 `applyStyleToParams(…, engine)`(따르기 켜진 항목만, Rnd Res가 켜지면 해상도는 랜덤이 이김, 값 없는 항목은 프로젝트 값). 샘플러(따르기 키 `sampler`): NovelAI 작업 = 그림체의 `sampler`/`scheduler`, ComfyUI 작업 = `comfySampler`/`comfyScheduler`(`applyStyleToParams`가 parameters에 넣고 `runComfyImage`가 그대로 씀; NovelAI 이름 → ComfyUI 이름 변환은 없음), 값이 없는 항목은 프로젝트 값(아무것도 안 쓰였으면 metadata `style.applied`에서 빠짐). Params의 "그림체 · 값" 표시(`styleItemValue(…, engine)`)와 목록 요약(`formatStyleSummary(params, engine)`)은 그 엔진의 이름만. 로라가 있는 그림체는 앞에 `@{sl:s<id>}` 마커 + `styleLoras['s<id>']`로 기존 로라 합치기(`from: 'style'`)에 태움 → 조립 순서 `프로젝트 키워드, 씬 키워드, 그림체 키워드, 그림체 프롬프트, 일반 프롬프트`(NAI·87 LoRA 노드 없는 워크플로는 키워드 없이). 미리보기/큐 프롬프트 보기는 그림체 프롬프트를 앞에(여러 개면 `{그림체: a | b}`)
- **기록**: metadata `style: {id, name, applied}`, `image_styles` 행, 그림체는 `image_bundles`에 안 넣음. 이미지 상세 "Style: 이름"(`data-image-style`, 클릭 → `/styles?style=`). 갤러리 `?style=<id>`(칩 + ＋ Filter "그림체" `gallery/style-filter-dialog.tsx`, 다운로드/내보내기 필터 포함)
- **그림체로 저장** (`components/common/save-as-style-dialog.tsx`, 순수 `src/lib/save-as-bundle.ts` + 테스트, 서버 `createStyleFromImage` in `functions/styles.ts` / 텍스트는 `createBundleFromImage`): 진입 = `/metadata` 헤더, 이미지 상세 오버레이, `/gallery/$imageId` 헤더(`data-save-as-style="open"`). 대화상자: 이름(자동 포커스, 중복은 인라인 오류 + Save 비활성) · 프롬프트(이미지 일반 프롬프트, 캐릭터 제외) · 네거티브 · 엔진 표시(그림체 엔진 = 이미지 엔진, `data-save-style-engine`) · 설정 체크 목록(값 있는 것만, 기본 모두 체크; ComfyUI 이미지의 sampler/scheduler는 `comfySampler`/`comfyScheduler`로 — 갤러리는 metadata `engine`, /metadata 업로드는 `87studio` 청크의 `engine`·`parameters`) · 로라 체크 목록(ComfyUI 이미지, 캐릭터 출처 제외, 켠 키워드 함께) · "텍스트 번들로 저장" 스위치(프롬프트만 → 텍스트 번들). 값 출처: 갤러리 = `generated_images.metadata`(`draftFromStoredMetadata`), /metadata = 파서 결과(`draftFromNaiMetadata`). 저장 후 토스트 "Open style" → `/styles?style=<id>`. 갤러리 이미지는 `thumbnail_image_id` + `image_styles`, 업로드 이미지는 장변 512px webp `data/style-previews/<id>.webp`(`preview-image.ts`; 실패 시 미리보기 없이 생성, 로그)
- 선택자(스모크): 목록 `data-style-item`, 상세 `data-style-detail`, `data-style-name(-error)`, `data-style-menu`/`-duplicate`/`-delete`, `data-style-usage`, `data-style-image`/`data-style-set-thumb`, Params `data-style-section` · `data-style-choice` · `data-style-select`/`data-style-option` · `data-style-chip`/`data-style-add`/`data-style-picker` · `data-style-pick`, 엔진 `data-style-engine="nai|comfyui"`(Segmented `[data-segment]`) · 확인 `data-style-engine-confirm` · 지울 항목 `data-style-engine-loss="sampler|loras"` · ＋ New `data-new-style` → `data-new-style-popover` · `data-new-style-engine="nai|comfyui"` · 목록 배지 `data-style-engine-badge`, 다른 엔진 `data-style-other-engine`(Select·칩) · `data-style-other-engine-note`, Params 그림체 로라 `data-style-loras` · `data-style-loras-group` · `data-style-loras-source`, 그림체 설정 샘플러 `data-style-sampler`/`data-style-scheduler`(보이는 엔진의 한 줄) · 안내 `data-style-comfy-no-samplers`, 씬 `data-scene-style="follow|scene"` · `data-scene-style-change`/`-popover`/`-own`/`-reset`, 일괄 `data-bulk-style-item`/`data-bulk-style`/`data-bulk-style-apply`, 저장 `data-save-as-style="open|dialog"`/`data-save-as-text`, 갤러리 `data-filter-option="style"`/`data-style-filter-option`/`data-filter-chip="style"`, 상세 `data-image-style`
- 테스트: `src/lib/__tests__/{styles,style-bundles}.test.ts`.
- **0030 채움**: 로라가 있거나 `comfySampler`/`comfyScheduler`(빈 문자열 제외)가 있는 그림체 = `comfyui`, 나머지 = `nai`, 그 뒤 다른 엔진의 샘플러 키 삭제. 스모크 `scripts/smoke/styles.mjs`(위 스모크 목록)
- **0031** (`0031_remove_legacy.sql`, 옛 형식 정리): `prompt_bundles`의 `negative`·`style_params`·`loras` 컬럼 삭제, 남은 `kind='style'` 번들 → `text`, 설정 키 `styles_migrated`·`styles_migration_record`·`migration_001_syntax_v1` 삭제, 이미지 metadata `style: {bundle}` → `{name}`(id 없음 = 링크 없는 글), 의상 목록의 숫자 id → `{id}` 엔트리. 앱에는 옛 job(`styleSlots`·숫자 `@{sl:N}`·`optionStyles`)·옛 그림체 번들 이전·옛 URL `/workspace/$projectId/scenes/$sceneId`를 읽는 코드가 없음

### Reference Image (참조 이미지)

- **Vibe Transfer** (NovelAI, `type = 'vibe'`): 참조 이미지의 스타일/분위기를 생성에 반영
  - 이미지를 NAI API로 인코딩하여 .bin 파일로 저장
  - strength, information_extracted 파라미터 조절
  - 인코딩에 사용한 모델 추적 (모델 변경 시 재인코딩 필요)
- **Precise Control** (NovelAI, `type = 'precise'`): 참조 이미지의 구도/포즈를 정밀하게 반영
  - 이미지를 생성 해상도에 맞게 리사이즈+레터박싱
  - strength, fidelity, referenceMode(character/style/character&style) 파라미터
- **SnapRef** (ComfyUI, `type = 'snapref'`): `87 Studio Reference` 노드로 Anima SnapRef 및 MOSS-Image SnapRef 참조 이미지 적용 (아래 「ComfyUI 엔진」 절의 SnapRef 참고)
- 프로젝트별 여러 참조 이미지 등록 가능, 개별 활성화/비활성화
- Quick Generate에서도 참조 이미지 사용 가능 (projectId = null)

### Generation Batch (생성 배치)

- 여러 생성 Job을 하나의 배치로 묶어 관리
- 배치별 큐 순서(queueOrder) 제어
- 배치 단위 상태 추적 (pending, running, completed, failed, cancelled)

### Tag Bookmark (태그 북마크)

- Danbooru 태그를 컬렉션으로 관리
- 북마크별 메모, 참고 이미지 저장 (갤러리 이미지 또는 업로드)
- 북마크 태그로 분류/정리 가능

### Quick Generate (빠른 생성)

- 프로젝트/씬 설정 없이 직접 이미지 생성하는 간소화 워크플로우
- 참조 이미지 지원
- 캐릭터 파츠 지원 (라이브러리 캐릭터 연결·기본 의상·헤어·글로벌 축 — "캐릭터 파츠" 절의 Quick Generate 파츠)
- 프로젝트 기반 플로우의 대안

### SD Studio 임포트

- 지원 파일(`src/lib/sd-studio-import.ts`, `import-dialog.tsx`, `functions/import.ts`): SD Studio 프로젝트 JSON, 씬 번들(`scene-bundle`) JSON, 단독 라이브러리(`library`) JSON, 그리고 여러 파일이 담긴 **ZIP** 아카이브(`fflate` `unzipSync`) 일괄 읽기
- 다중 팩 선택·이름 편집, 임베드/동반 라이브러리 조각(`libKey.pieceName`) 개별 체크 필터링, `importScenePacks`로 여러 팩 한 번에 가져오기
- **다중 슬롯 처리 모드** (`multiSlotMode`, localStorage `87studio-sdstudio-import:multiSlotMode`): `expand`(카테시안 곱으로 씬 전개, 기본) / `wildcard`(1씬 유지 + `||a|b||` 인라인 와일드카드로 합침) / `first`(첫 활성 항목만)
- **프롬프트 가중치 문법 정규화** (`src/lib/prompt-emphasis.ts` `normalizePromptEmphasis`, 기본 ON, localStorage `87studio-sdstudio-import:normalizeEmphasis`): `{tag}`/`[tag]`/`(tag:1.2)`/`2.0::tag::`/불균형 괄호 등을 정규 NAI V4 숫자 가중치(`N::tag::`)로 통일 (단부루 괄호 수식어·이모티콘·`@{slot:…}`/`@{bundle:…}` 보존)

### 에셋 후처리 (배경 투명화 · 캐릭터 외곽선)

- 스펙: `docs/superpowers/specs/2026-12-21-asset-postprocess-design.md`, 마이그레이션 `0033_asset_postprocess.sql`. NAI·ComfyUI 엔진 무관하게 동일한 UX로 캐릭터 스탠딩/표정 차분 에셋의 투명 배경화와 비파괴 외곽선을 제공 (기본 OFF)
- **설정 (`AssetPostprocessConfig`, `src/lib/postprocess.ts`)**: `autoRemoveBackground: boolean`, `outline: { enabled, color('#ffffff'), width(1..64, 기본 6), feather(0..20, 기본 1), opacity(0..100, 기본 100) }`
  - 프로젝트(`projectId != null`): `projects.parameters.postprocess`, 빠른 생성(`projectId == null`): DB `settings.quick_postprocess` (서버가 갤러리·서빙·ZIP 내보내기 시 읽음). 공통 해석 `getPostprocessConfig(projectId)`
- **DB 컬럼 (`generated_images`, 0033)**: `has_alpha`(원본 자체 투명 픽셀 ≥ 0.1%), `cutout_path`(`data/cutouts/<projectId|quick>/<name>.png`), `cutout_thumbnail_path`(`data/cutout-thumbnails/...`). 투명 소스 우선순위 = `cutoutPath ?? (hasAlpha ? filePath : null)`. 원본 `data/images/...`는 절대 덮어쓰지 않음. 이미지 삭제·고아 파일 정리(`storage.ts`)가 cutout 파일도 함께 관리
- **배경 투명화 (`services/bg-remove.ts`, `workers/bg-remove-worker.mjs`)**: ISNet Anime(`isnetis.onnx`, Apache-2.0, ~176MB, 설정 › 데이터 `bgRemove`에서 선택 다운로드). `child_process.fork` 워커에서 GPU(`dml`/`cuda`/`coreml`) → `cpu` 자동 폴백, 유휴 5분 후 자동 종료. 생성 시(`generation.ts`) 원본 저장 후 `detectImageHasAlpha` 기록 → `autoRemoveBackground && !hasAlpha`면 자동 실행(ComfyUI RGBA 출력처럼 이미 `hasAlpha=1`이면 생략; 모델 미설치/실패 시 경고 로그만 남기고 큐 진행 유지). 갤러리 선택 모드 일괄 및 이미지 상세 단일 수동 배경 제거/복원 지원
- **캐릭터 외곽선 (`src/lib/outline.ts`, `services/postprocess.ts`)**: 순수 TypeScript(8연결 소형 알파 노이즈 제거 + Felzenszwalb-Huttenlocher Exact 2D Euclidean Distance Transform + smoothstep + destination-over 합성). `/api/processed-images/:id?size=thumb|full&v=<hash>`(Nitro `src/server/api/data-files.ts`)에서 온디맨드 렌더링 + 서버 메모리 LRU 캐시(64항목 / 48MB) + ETag. 외곽선이 꺼져 있으면 정적 `/api/cutouts/`·`/api/cutout-thumbnails/`를 그대로 서빙
- **UI (`components/postprocess/`)**: 워크스페이스·빠른 생성 헤더에 `PostprocessHeaderButton`(활성 시 `--primary` 소프트 강조) + Params 하단 요약(`PostprocessSummary`) → `PostprocessDialog`(좌 설정 + 우 실시간 미리보기(저장 전 값 반영, 투명 이미지 선택 또는 기본 실루엣, 체커/어두움/밝음 배경)). 갤러리·상세·워크스페이스(씬 카드·상세·비교·월드컵)·빠른 생성(뷰어·히스토리) 모두 공통 URL 헬퍼(`use-postprocess.ts`)로 설정 반영 + 투명 체커보드 배경. 갤러리·상세에 `원본 보기` 토글(`87studio-postprocess-original`), `ImageDetailPostprocessBar`(배경 제거/복원·배경 전환). `DownloadDialog`/`prepareDownload`에서 ZIP 내보내기 시 투명 배경·외곽선 적용 여부(오버라이드 포함) 선택 가능
- 테스트: `src/lib/__tests__/{outline,postprocess}.test.ts`

### 이미지 메타데이터 인스펙터 (/metadata)

- 가져오기 대화상자(프로젝트 생성 / Quick Generate 전송 / Quick Generate 드롭)는 `components/common/metadata-import-options.tsx` 공용: Prompts 그룹(긍정/부정/캐릭터) + "모든 생성 설정 동기화" 마스터 토글(기본 ON, 시드 제외) 아래 설정별 체크박스(모델·크기·스텝·CFG·리스케일·샘플러·스케줄·UC 프리셋·SMEA/DYN·VAR+·DECRISP·시드(기본 OFF)), 현재값 → 가져올 값 표시
- 모델은 PNG `Source` 텍스트(예: "NovelAI Diffusion V4.5 4BDE2A90")에서 버전 토큰으로 매핑, 해시 테이블(`KNOWN_SOURCE_HASHES`)에 없으면 Full 가정 + UI에 "Full assumed" 표시, 모델 정보가 전혀 없으면 현재 모델 유지 안내. 스텔스 알파도 `Source` 키 사용
- 매핑은 `naiMetadataToParams` 한 곳(V5는 VAR+/DECRISP 제외, SMEA/DYN은 V3 프로파일만, 앱이 편집할 수 없는 샘플러는 건너뜀), 프로젝트 생성은 선택된 키만 `projects.parameters`에 저장(나머지는 기본값)

- NAI 생성 이미지를 드래그 앤 드롭으로 업로드
- PNG tEXt 청크 또는 Stealth Alpha 방식으로 메타데이터 파싱
- 추출된 프롬프트, 파라미터, V4 캐릭터 캡션 등을 표시
- 메타데이터에서 직접 새 프로젝트 생성 가능 (선택적 필드 임포트)

### 이미지 다운로드 시스템

- 필터 기반 이미지 일괄 다운로드 (ZIP 형식)
- **필터 조건**: 프로젝트, 씬, 즐겨찾기, 최소 별점, 최소 승률, 태그, 직접 이미지 선택
- **파일명 템플릿**: `{{project_name}}`, `{{scene_name}}`, `{{seed}}`, `{{index}}`, `{{date}}`, `{{rating}}`, `{{id}}`, `{{wins}}`, `{{win_rate}}`
- 기본 템플릿: `{{project_name}}_{{scene_name}}_{{seed}}`
- ZIP은 5분 후 자동 삭제

### 스토리지 관리

- 파일시스템 vs DB 정합성 통계 조회 (총 파일 수, 크기, 고아 파일 수)
- 고아 파일 정리 (DB에 없는 파일 삭제 + 빈 디렉토리 정리)

### 온보딩 시스템

- 처음 사용자를 위한 단계별 가이드 튜토리얼 (9단계: 환영 → API 키 설정 → 프로젝트 생성 → 워크스페이스 진입 → 프롬프트 작성 → 씬 추가 → 씬 편집 → 플레이스홀더 입력 → 이미지 생성)
- Spotlight 하이라이트 + 안내 툴팁으로 UI 요소 강조 (대상이 비활성 탭 안에 있으면 `fallbackTarget` = 해당 탭 트리거 강조)
- 이벤트/라우트/조건 기반 자동 진행, 수동 진행, 건너뛰기 지원
- localStorage에 진행 상태 저장

### 이미지 비교

- 같은 씬에서 생성된 이미지들을 나란히 비교 (`compare-dialog.tsx`)
- 4장씩 페이지네이션, 시드/즐겨찾기/별점/승률 정보 표시

### 씬 팩 변환 (프로젝트 씬 → 글로벌 템플릿)

- 프로젝트의 커스텀 씬을 글로벌 씬 팩으로 역변환 (`convert-to-template-dialog.tsx`)
- 선택한 씬들의 플레이스홀더를 글로벌 씬 팩 템플릿으로 저장

## 프롬프트 합성 규칙

0. (캐릭터 파츠) 연결된 캐릭터 또는 기본 의상이 있는 슬롯만: 유효 축 값 = 축 기본값 ← 슬롯 기본값 ← 씬 ← 캐릭터 오버라이드. 조건을 통과한 캐릭터 조각 → `@{char}`, 의상 조각 → `@{outfit}`. 토큰이 char_prompt에 있으면 그 자리, 없으면 `char, outfit, 자유 프롬프트` 순으로 앞에 붙임. 그 뒤 아래 규칙 적용 (파츠 없는 슬롯은 기존과 동일)
1. `@{bundle:name}` 번들 참조를 해당 번들의 content로 치환
2. project.general_prompt의 `@{slot:name}`를 project_scenes.placeholders 값으로 치환
3. 각 character.char_prompt의 `@{slot:name}`를 character_scene_overrides.placeholders 값으로 치환
4. 매칭되지 않는 플레이스홀더는 빈 문자열로 처리
5. 합성된 최종 프롬프트는 generation_jobs.resolved_prompts에 JSON으로 저장 (재현용)
6. **중첩 플레이스홀더 불가** (`@{slot:}` 구문 내 중첩 미지원)
7. 프롬프트 템플릿에서 **플레이스홀더 목록을 자동 추출**하여 씬 편집 UI에 입력 필드로 표시

## 이미지 생성 (비동기)

- NAI API를 직접 호출하여 이미지를 생성
- **모델 선택 가능**: V5 Curated/Full, V4.5 Curated/Full, V4 Curated/Full, V3 Anime, Furry V3 (기본: `nai-diffusion-4-5-full`)
- 배치 생성 지원: "프로젝트A × 웃음 × 20장" 형태
- **여러 씬을 한번에 선택하여 배치 생성 가능** (예: 프로젝트A × [웃음, 슬픔, 화남] × 각 10장)
- 프로젝트 내 여러 캐릭터는 **한 이미지에 포함되는 캐릭터들**임 (캐릭터별 독립 생성이 아님)
- **참조 이미지 지원**: Vibe Transfer (스타일 반영), Precise Control (구도/포즈 반영)
- 생성 요청은 배치(batch) 단위로 큐에 등록되고 백그라운드에서 순차 처리 (~7초/장)
- **동시 API 요청은 1개**, 생성 간 기본 딜레이 500ms (사용자 조절: 0~30초)
- 생성 중에도 사용자는 갤러리 탐색, 프리셋 편집 등 다른 작업 가능
- TanStack Query polling으로 진행률 실시간 확인 (2초 간격)
- **NAI API 호출 실패 시 해당 job 상태를 failed로 설정** (errorMessage에 원인 저장, 자동 재시도 없음)
- **작업 취소**: 현재 진행 중인 API 요청은 완료 대기, 큐 내 나머지 대기 작업만 취소
- **서버 재시작 복구**: running 상태 job을 pending으로 리셋, 대기 중인 모든 job 재큐잉
- 완료 시 알림

## 갤러리 및 즐겨찾기

- 생성된 이미지는 자동으로 프로젝트 + 씬 태그가 붙어 저장
- 필터링 축: 프로젝트별, 씬(포즈)별, 즐겨찾기, 태그별, 글로벌 씬 기준 크로스 프로젝트
- **프롬프트 태그 필터** (`promptTag` URL 파라미터): "＋ Filter → Prompt tag" (단부루 자동완성 다이얼로그). `foo_bar`/`foo bar`, 대소문자 무시, `1.2::tag::`·`{tag}`·`[tag]`·`\(` 이스케이프를 제거한 뒤 쉼표 토큰 단위로 일치. `src/lib/prompt-tags.ts`(순수 함수, 테스트 있음) + `image-query.ts`에서 SQL LIKE 사전 필터 후 SQLite 사용자 함수 `prompt_has_tag`로 정확 일치 (페이지네이션·이전/다음 키셋과 호환)
- 즐겨찾기 토글, 별점(1~5), 메모 기능
- **태그**: 사용자가 직접 수동으로 이미지에 태그 부여
- 각 이미지에 생성 시 사용된 전체 프롬프트, 파라미터, 시드값 등 메타데이터 보존
- 이미지는 로컬 파일시스템에 저장, 썸네일 자동 생성
- **갤러리 레이아웃**: 무한 스크롤 그리드 (헤더 "Gallery {n}", 액션 Select·Export, 툴바 = 필터 칩 + ＋ Filter + 정렬 + 카드 크기 슬라이더 `87studio-grid-gallery`)
- **이미지 상세**: 별도 라우트 (`/gallery/$imageId`)
- **그림체 필터**: URL `?style=<id>` (`image_styles` 조인, 칩 + ＋ Filter "그림체", 그림체 상세 "갤러리에서 보기"·이미지 상세에서 진입; 다운로드/내보내기에도 적용)
- **로라 필터**: URL `?lora=<로라 이름>` (`image_loras` 조인, 칩 + ＋ Filter "로라"(`gallery/lora-filter-dialog.tsx`, 검색 + 폴더 그룹 + 이미지 수, 열 때만 목록 로드), 이미지 상세 로라 이름·/loras "갤러리에서 보기"에서 진입; 다운로드/내보내기에도 적용)
- **최소 승률 필터**: `+ Filter` → Min win rate (50/60/70/80%), URL `?minWinRate=`, 매치가 1회 이상인 이미지만 (`listImages`, 헬퍼 `src/lib/win-rate.ts`)
- **일괄 태그**: 선택 헤더의 Tag 팝오버 (`bulk-tag-popover.tsx`, `getImageTagCounts`/`bulkUpdateImageTags`) — 전체가 가진 태그는 클릭 시 제거, 그 외는 추가, 새 태그 생성 가능
- **태그 북마크에 추가**: 이미지 상세(오버레이/라우트 헤더)와 선택 헤더의 북마크 팝오버 (`add-to-bookmark-popover.tsx`, `addBookmarkImagesFromGallery`, 이미 있는 이미지는 건너뜀)
- **일괄 다운로드**: 필터/선택 기반 ZIP 다운로드 (파일명 템플릿 지원)

## 프론트엔드 UI 세부사항

### 페이지 프레임 (브라우즈 페이지 공통)

- 페이지 제목/개수/액션은 **앱 헤더**(h-12)에 둔다: `usePageHeader({ items?, count? })`(개수는 muted, 마지막 크럼 뒤) + `<HeaderActions>`(헤더 우측 포털; 모바일에서는 아이콘 버튼으로 축소, 줄바꿈 없음). 페이지 내부 큰 제목/설명 문단 없음 (`PageHeader` 삭제)
- 콘텐츠는 전폭 + `p-4 md:p-6` (중앙 좁은 컬럼 없음)
- 선택 모드: `<HeaderActions selecting>` + `<SelectionBar>`가 헤더 액션 영역을 대체 (브레드크럼 숨김, 헤더 배경 primary 소프트) — 떠다니는 벌크 바 없음
- 레이아웃 라우트가 자식 라우트(`/gallery/$imageId`)를 품으면 자식 상세 중에는 부모 헤더 컴포넌트를 렌더하지 않는다 (헤더 상태 덮어쓰기 방지)

### 대시보드 (/)

- 헤더 "Projects {n}", 액션: 이름 검색(클라이언트) + ＋ New Project(`default`, 온보딩 앵커 `new-project-btn`)
- 실행 스트립(`data-running-strip`): 큐에 대기/진행 작업이 있을 때만 — 상태 점, 배치 라벨, 진행바(brand gradient), 완료/전체, `/queue` 링크
- 프로젝트 카드 그리드(auto-fill 220px): 3:2 커버(썸네일/최근 이미지, 없으면 아이콘), 이름, "{씬} scenes · {이미지} images · 상대 시간"(`listProjects`가 `sceneCount` 포함), ⋯ 메뉴(이름 변경/복제/삭제), 마지막 칸 점선 ＋ New 카드. 빈 상태: 환영 + New + 메타데이터 임포트 링크
- API 키 미설정이면 설정으로 가는 얇은 안내 줄

### 워크스페이스 (/workspace/$projectId)

- `EditorShell` 기반 (빠른 생성과 동일한 리사이즈·접기 3패널, 모바일 Edit/Result/History)
- 헤더: 프로젝트 썸네일 + 이름(클릭해 변경) + 저장 상태, 에셋 후처리(`PostprocessHeaderButton`) / 씬 템플릿(SD Studio 가져오기 포함) / Export
- 좌측 탭 (빠른 생성과 동일): Prompt(상단 `EditorStyleBar` + general/negative) · Chars(캐릭터 프롬프트, 추가/삭제) · Refs(활성 참조 수 배지; NAI Vibe/Precise 또는 ComfyUI SnapRef) · Params(하단 에셋 후처리 요약 포함)
- 고정 푸터: 진행률 + "N scenes · M images" + Generate M (Ctrl/Cmd+Enter)
- 중앙 씬 모드(기본): `[SceneRail | SceneView]`
  - SceneRail: 헤더(Scenes N, ▦ 보드, ＋ 씬 추가, ⋯ 정렬/선택 모드/씬 템플릿/새 팩/Default ×N, 너비 토글), 검색(`?q=`) 입력 안에 필터 버튼(All=아이콘만, 활성=라벨 칩 Reserved/No images, 클릭 → All·Reserved·No images 드롭다운 + 개수), 팩 그룹(접기 상태 저장), 행 = 썸네일·이름·예약 스테퍼·메뉴(호버 "…"/우클릭), ↑/↓ 선택 이동(replace)
  - ＋ 씬 추가: Popover(이름 · 팩 Select(기본=선택 씬의 팩) · "현재 씬 값 복사" 체크(플레이스홀더+캐릭터 오버라이드) · Cancel/Add). 같은 팩에 중복 이름이면 인라인 에러. 추가 후 새 씬 선택(`?scene=`, push)·레일 스크롤·접힌 팩 펼침·필터 해제. `addProjectScene`이 `packId`/`copyFromSceneId`/중복 검사(`DUPLICATE_SCENE_NAME`) 지원
  - 선택 모드: 선택 상태(`checkedIds`)는 워크스페이스 라우트가 소유해 레일·보드가 공유. 켜면 레일 헤더가 선택 헤더(✕ · 전체선택 체크박스 · "n selected" · 장수 설정 Popover · 내보내기 · ⋯ 템플릿/기본 장수로/삭제(확인))로 바뀌고(한 줄 유지, n=0이면 액션 비활성), 씬 모드 중앙은 SceneView 대신 **선택 그리드**(보드 카드 그리드 + 체크박스, 레일 검색·필터 반영, 카드 크기 슬라이더, 같은 선택 헤더)가 표시된다. 종료하면 선택한 씬의 SceneView로 복귀. compact 레일은 ✕+개수 배지만(액션은 중앙 헤더)
  - 너비: 216px / 56px(compact: 썸네일+장수 배지, 이름 툴팁). **수동 토글만**(자동 compact 없음), 선택은 프로젝트별 저장(`87studio-scene-rail:<id>`), 기본 expanded
  - SceneView (`?scene=<id>`): 이름 변경, 비교, 토너먼트, 템플릿 변환, 썸네일 초기화, `SceneRecipePanel`(상단 `SceneContextBar`(그림체·전역 축·로라·미리보기 토글) + 캐릭터 등장·파츠·헤어·위치 통합 편집 + 프롬프트 미리보기), 접이식 플레이스홀더, 이미지 그리드(`imageSort`). 선택 없음·잘못된 id·삭제된 씬 → 레일 순서 첫 씬 자동 선택(replace)
- 보드 모드 (`?view=board`): 레일 숨김, 팩별 카드 그리드 + 검색+필터(레일과 같은 컴포넌트)/카드 크기 슬라이더/선택/＋ 씬 추가/닫기. 카드 클릭 → 해당 씬으로 씬 모드 복귀. 선택 모드에서는 툴바가 선택 헤더로 대체되고 카드 클릭은 체크 토글
- 팩 0개: 빈 상태(씬 템플릿 / 씬 추가), 레일 숨김 (빈 팩만 있으면 레일 + 빈 상태)
- Ctrl/Cmd+K: 씬 팔레트 (이름·팩 검색, Enter로 선택; 프롬프트 에디터 안에서도 동작, 다른 다이얼로그가 열려 있으면 무시)
- 모바일: Result 패널 상단 "Scenes ▾ {현재 씬}" → 하단 Sheet에 전체 레일(선택 시 닫힘, 헤더에서 보드 진입)
- 우측: 프로젝트 히스토리 (클릭 → 이미지 상세 오버레이), 갤러리 링크
- 이미지 비교 (같은 씬 이미지 나란히 비교)
- 씬 팩 변환 (프로젝트 씬 → 글로벌 템플릿)
- SD Studio JSON 임포트
- 이상형 월드컵 (토너먼트)

### 씬 템플릿 다이얼로그 (`scene-pack-dialog.tsx`)

- 워크스페이스 헤더 / 레일 ⋯ "Scene templates"로 열림. 데스크톱: `w-[min(1200px,94vw)] h-[88vh]`, 3패널 리사이즈 (Packs · Scenes · Editor, 폭은 localStorage `87studio-templates-layout`에 사용자 조절 후 저장). 모바일(<768): 전체 화면 스택 Packs → Scenes → Editor (헤더 뒤로가기, Scenes 단계에 Apply 푸터)
- **Packs**: ＋ 팝오버(이름·설명), 행 ⋯/우클릭: Rename, Edit description, Duplicate, Delete(확인; 이미 프로젝트에 적용된 스냅샷은 영향 없음). 열면 첫 팩 자동 선택, 체크박스는 기본 전체 선택
- **Scenes**: 검색, ＋ 팝오버(이름 + 선택 씬 값 복사), 행 = 적용 체크박스 + 이름 + 키 개수, ↑/↓ 선택 이동, ⋯/우클릭: Rename, Duplicate, Move up/down(`reorderScenes`), Delete. 편집 중인 씬 선택과 적용 체크박스는 별개
- **Editor**: 씬 이름 클릭 → 인라인 이름 변경, 키마다 지연 로딩 CodeMirror(최소 2줄, ~12줄까지 자동 확장 후 스크롤; 단부루/번들/가중치), 키 이름 클릭 → 이름 변경(순서 유지), 키 삭제, ＋ Add key 팝오버(같은 팩 다른 씬의 키 + 프로젝트 `@{slot:…}` 이름 추천). 값은 800ms 디바운스 자동 저장, 씬 전환·다이얼로그 닫기·Apply·복제 전에 flush (편집 값은 부모 상태에도 즉시 반영)
- **Apply**: "Apply N scenes to project" (0개면 비활성, 기본 `variant="default"`). `assignScenePack({ projectId, scenePackId, sceneIds? })` — `sceneIds`를 생략하면 팩 전체(기존 동작), 있으면 해당 씬만 스냅샷
- Generate(Ctrl/Cmd+Enter)/씬 팔레트(Ctrl/Cmd+K) 단축키는 `[data-slot="dialog-content"]` 가드로 다이얼로그가 열려 있으면 무시

### 메타데이터 인스펙터 (/metadata)

- 빈 상태: 전체 영역 드롭존. 로드 후: 좌 이미지 미리보기(파일명/크기/교체) + 우 탭(Prompt/Characters/Parameters/References/Raw), 모바일은 세로 스택(이미지 최대 40vh), 페이지 어디에 드롭해도 이미지 교체

- 이미지 드래그 앤 드롭 업로드
- NAI 메타데이터 추출 (PNG tEXt, Stealth Alpha)
- 프롬프트, 파라미터, V4 캐릭터 캡션 표시
- 메타데이터에서 프로젝트 직접 생성

### 설정 페이지 (/settings)

- 데스크톱(≥1024): 좌측 sticky 섹션 내비(9개 섹션: General / Generation / ComfyUI / Agent / Appearance / Tag Search / Data / Storage / Help, 스크롤 스파이) + 우측 카드(max 720px). 그 미만: 상단 sticky 칩 행
- API 키는 마스킹 + 표시 토글 + 상태 배지(미설정/설정됨/유효), 스토리지 정리는 확인 다이얼로그

- NAI API 키 입력/저장 및 계정 Anlas/사용량 요약
- 이미지 생성 간 딜레이 설정 (기본 500ms, 범위 0~30초), **딜레이 흔들기** (`generation_delay_jitter` '1'/'0', 기본 꺼짐; 요청 사이 대기를 `round(딜레이 × (0.5 + rand))`로 변동), SD 문법 붙여넣기 자동 변환 토글
- ComfyUI 설정(폴더·주소·87 노드 설치·SnapRef 상태·워크플로 등록)
- 스튜디오 에이전트 설정(OpenAI 호환 URL·API 키·모델·컨텍스트·비전·기본 모드 등)
- 언어 선택 (English / 한국어), UI 스케일
- 태그 검색(자연어 검색 EmbeddingGemma), 선택 데이터 관리(Danbooru / 한국어 / 자연어 / 배경 제거 모델), 스토리지 관리(통계 조회, 고아 파일 정리), 도움말(온보딩 다시 보기)

### 프롬프트 번들 (/bundles)

- 프롬프트 스니펫 라이브러리 관리
- 번들 CRUD, 태그 분류
- 번들 갤러리 이미지 연결
- `MasterDetail`: 좌측 리사이즈 목록(검색 + ＋ New, 썸네일·이름·태그 칩 행), 우측 상세(`PromptEditorHeader` + 프롬프트 에디터). 모바일은 목록 → 상세(뒤로가기)

### 빠른 생성 (/generate)

- 프로젝트/씬 설정 없이 직접 이미지 생성 (Prompt 탭 상단 `EditorStyleBar`, 헤더 `PostprocessHeaderButton` 포함)
- 참조 이미지 지원 (NAI Vibe/Precise · ComfyUI SnapRef), 캐릭터 파츠·헤어·위치·로라·에셋 후처리 지원
- Ctrl/Cmd+Enter로 생성

### 큐 (/queue)

- 전폭. 헤더 "Queue {활성 배치 수}", 액션: Pause/Resume
- "Now generating" 카드(`data-now-generating`): 실행 중 배치의 최신 씬 이미지 미리보기, 프로젝트 · 씬, 진행바(brand gradient), 완료/전체, 배치 취소
- 대기 배치 목록(드래그 재정렬, 확장 시 작업 재정렬·프롬프트 보기, 취소), 완료/실패/취소 히스토리는 기본 접힘(개수 표시, 실패 재시도 유지)

### 태그 갤러리 (/tags)

- Danbooru 태그 검색 및 상세 정보 조회
- 태그 북마크 컬렉션 관리 (검색 옆 ＋ New → 태그 이름 입력으로 북마크 생성)
- 북마크별 참고 이미지 갤러리
- 북마크 상세 "이 태그를 쓴 이미지": 결과 프롬프트(general + 캐릭터, 네거티브 제외)에 태그가 쉼표 구분 토큰으로 포함된 갤러리 이미지의 개수 + 최신 24장 썸네일 (클릭 → 이미지 오버레이, `detailTag`로 이전/다음이 해당 목록을 순회), "갤러리에서 보기" → `/gallery?promptTag=<tag>` (다이얼로그 내장 모드에서는 숨김)
- 번들과 같은 `MasterDetail` (페이지 `87studio-master-detail:tags`, 프롬프트 에디터 다이얼로그 `tag-dialog`)

### 캐릭터 편집 (Quick Generate Chars 탭 / 워크스페이스 Chars 탭 공용 `CharactersEditor`)

- 헤더 "Characters n", 칩 탭(캐릭터당 1개, 선택=primary 소프트) + "＋ Add" 칩 + 선택 캐릭터 ⋯ 메뉴(Rename·Duplicate·Move left/right·Delete 확인). Add는 이름 입력 없이 "Character N"을 즉시 만들고 선택 + 이름 필드 포커스
- 본문: Name 입력, Prompt(태그 갤러리 + 확장) 에디터(최소 ~8줄), Negative는 접이식(비어 있으면 기본 접힘 + "(empty)")
- 0개: 안내 문구 + Add 버튼
- 워크스페이스: `characters-panel.tsx`가 debounced 저장·pending-saves flush·삭제/방금 추가 안전 처리를 유지하고, 순서 이동은 `moveCharacter`(UNIQUE(project_id, slot_index)를 임시 인덱스로 우회, 한 트랜잭션), 복제는 `duplicateCharacter`(프롬프트/네거티브 + character_scene_overrides 복사). Quick Generate는 로컬 배열(`src/lib/characters.ts`의 moveItem/nextCharacterName/duplicateName)

### 프롬프트 에디터 (CodeMirror 6)

- 단부루(Danbooru) 태그 자동완성 (`/danbooru-tags.json`)
- `@{slot:name}` 구문 하이라이팅 (시각적으로 구분)
- `@{bundle:name}` 번들 참조 하이라이팅, 자동완성, 호버 툴팁
- 존재하지 않는 참조 경고 하이라이팅
- 가중치 구문 하이라이팅
- **SD 문법 붙여넣기 변환**: 붙여넣은 텍스트가 A1111 문법이면 NAI 문법으로 자동 변환 (`(a:1.2)`→`1.2::a::`, `(a)`→`1.1::a::`, `[a]`→`0.91::a::`, `(` `)`→`(` `)`, `<lora:…>`·`BREAK` 제거, 중첩 가중치는 곱해 구간별로 평탄화, Dynamic Prompts `{a|b}` → 인라인 와일드카드 `||a|b||` — 안에 `|`가 있고 다른 중괄호가 없는 최상위 `{…}`만, `{tag}`·`@{…}`·중첩은 그대로). 순수 로직 `src/lib/sd-to-nai.ts`(`convertSdPrompt`, `looksLikeSd`; 테스트 있음), 괄호 불균형이면 변경 없음. 에디터는 원본 삽입 → 변환 2단계(`isolateHistory`)라 Ctrl+Z 한 번이면 원문 복원 + 토스트 "되돌리기". 설정 › 생성의 토글, localStorage `87studio-sd-paste-convert`(기본 ON, `sd-paste-pref.ts`). 스모크 `scripts/smoke/sd-paste.mjs`(NAI_MOCK 서버 전용, DB 쓰기 없음)
- 우클릭 컨텍스트 메뉴 (태그 정보, 복사, 삭제, Danbooru 페이지)
- 전체 화면 확장 편집 (에디터가 다이얼로그 본문 높이를 채움, 헤더에 태그 갤러리 버튼)
- 모든 프롬프트 입력(Quick Generate prompt/negative/캐릭터, 워크스페이스 prompt/negative/캐릭터, 플레이스홀더)에 태그 갤러리 버튼 (`useTagGallery`)
- general_prompt, negative_prompt, char_prompt, char_negative 모두에 적용

### 태그 어시스트 (자동완성 · 커서 태그 카드 · Tag Search 창)

- 데이터: `data/danbooru.db`(읽기 전용, `STUDIO_DATA_DIR` 반영). 서버 접근은 `src/server/services/tag-index.ts`(`getDanbooruDb`, `suggestTagsFor`, `searchTagsFor`, `getTagInfoFor`), server fn은 `src/server/functions/tag-assist.ts`(`suggestTags`, `getTagInfo`, `searchTagsWindow`, `hasTagDb`, `setTagDescription`)
- **세부 카테고리**: `src/lib/tag-categories.ts` 상단에 카테고리 목록과 매핑 규칙 문서화. `tag_groups` 그룹(점수) + 이름 규칙으로 일반 태그를 분류, 나머지는 `misc`. 모든 태그 결과에 `top`/`fine` 포함. **일반 태그의 top = NAIA 12그룹**(fashion·body·pose·emotion·place·object·people·situation·concept·presentation·sexual·misc, ko 라벨은 NAIA 그룹명): 한국어 태그 데이터에 있으면 그 그룹 + fine = `ko:<소분류>`(`koFineKey`; ko 로캘에서만 소분류 라벨, 그 외는 그룹 라벨 — `fineLabel`), 없으면 규칙 분류 결과의 부모 그룹(subject→people, expression→emotion, … 매핑은 tag-categories.ts 헤더). Danbooru 비일반(character·artist·copyright·meta)은 그대로. Tag Search 하위 칩: 한국어 데이터가 있으면 ko 로캘에서 NAIA 소분류(상위 14개, `getKoTagCategories`), en은 그룹 탭만, 데이터가 없으면 규칙 하위 카테고리
- **설명**: 스튜디오 DB `tag_descriptions(tag, locale, text, source, updated_at)` (마이그레이션 0018) → 없으면 위키 본문 요약(`src/lib/dtext.ts` `wikiSummary`, DText 제거). 현재는 `setTagDescription`만 쓰기 가능(향후 번역/임포트용). 순서 = 수동 `tag_descriptions` → (UI 로캘이 `ko`일 때만) NAIA 한국어 설명 → 위키 요약. **UI에는 출처 라벨·표기를 두지 않음**(출처는 THIRD_PARTY_NOTICES.md·README·LICENSE에만)
- **자동완성**: 순위 exact > alias exact > prefix > alias/other_names prefix > substring(≥3자), 가중치 문법 제거, 20개. 행 = 색 태그 + 세부 카테고리 라벨 + 게시물 수 + 별칭 힌트(`← alias`, 선택 시 정식 태그 삽입) + "in prompt" 표시, 옆에 정보 패널(`info`). 순수 로직 `src/lib/tag-query.ts`
- **한국어 태그 데이터 (NAIA2.0)**: `naia-ko-v<KO_TAGS_VERSION>.db`(SQLite: `meta`, `ko_tags(tag, small_category, group_key, description, keywords, count)`, `ko_keywords(keyword, tag, kind)` — kind 1 = `<무늬>` 같은 그룹 토큰), 빌드는 `scripts/build-ko-tags.mjs`(NAIA 매핑에 없는 대분류는 스크립트의 `SUPPLEMENT_*`로 배치). 서버 `src/server/services/ko-tags.ts`: 열기/닫기/조회만(**자동 다운로드 없음**, 설치는 설정 › 데이터 = 「선택 데이터 (Settings › Data)」 절), 파일은 `data-registry.ts`의 `koFilePath()`(데이터 디렉토리의 최신 `naia-ko-v<N>.db`)로 찾으므로 직접 넣어 둔 파일도 그대로 사용. 한글이 포함된 질의는 자동완성(`suggestTagsFor`)·Tag Search(`searchTagsFor`)에서 키워드 일치(exact > prefix > substring(≥2자), 일반 키워드 > 그룹 토큰, 게시물 수; 띄어쓰기 변형 지원)로 영어 태그를 찾고 행에 `← 줄무늬` 힌트(자동완성 `kind` `ko_*`, Tag Search `via`), 삽입은 영어 태그. 순수 로직 `src/lib/ko-tags.ts`. 설정 › 태그 검색의 `KoTagsCard`는 설정 › 데이터로 가는 안내 한 줄
- **커서 태그 카드** (`prompt-editor/tag-caret-info.ts`): 클릭/방향키로 태그에 멈추면 300ms 후 표시(타이핑·자동완성·Esc·blur 시 숨김, 모르는 태그는 없음). 칩(별칭/함의/피함의/같은 그룹) 클릭 → 현재 토큰 뒤에 `, tag` 삽입. 에디터 헤더 토글, localStorage `87studio-tag-info`
- **Tag Search 창** (`components/tag-search/`): 비모달 플로팅 창, Ctrl/Cmd+Shift+F(전역) 또는 에디터 헤더 🔍. 제목줄 드래그/우하단 리사이즈/뷰포트 클램프/더블클릭 리셋, localStorage `87studio-tag-search-window`(순수 로직 `src/lib/floating-window.ts`). "프롬프트에 추가"는 마지막으로 포커스한 에디터(`editor-registry.ts`)에 삽입. 모바일(<768)은 하단 시트. 모달 다이얼로그(확장 에디터) 안에서는 다이얼로그 콘텐츠에 포털
- 스모크: `scripts/smoke/tag-assist.mjs` (NAI_MOCK 서버 + `danbooru.db`를 데이터 디렉토리에 복사한 throwaway 데이터). 영어/모바일 구간은 한국어 데이터 없이(규칙 폴백), 한국어 구간은 시작 시 빌드된 `naia-ko-v1.db`(`KO_DB`, 기본 `<SMOKE_OUT>/../naia-ko-upload/`)를 데이터 디렉토리에 복사해 검증(`SMOKE_ONLY=ko`로 이 구간만 실행; 원격 Danbooru 구간은 네트워크 필요)

### 반응형 디자인

- **데스크톱**: 풀 레이아웃, 사이드바 네비게이션 (`/workspace`, `/generate` 진입 시 자동 접힘)
- **태블릿**: 아이콘 모드로 축소된 사이드바, 적응형 그리드
- **모바일**: 헤더의 `SidebarTrigger`로 여는 offcanvas 사이드바 시트 (하단 네비게이션 없음, 이동 시 자동 닫힘), 단일 컬럼 레이아웃, 터치 최적화

## NAI API 세부사항

### 엔드포인트

- 이미지 생성: `https://image.novelai.net/ai/generate-image`
- 이미지 생성 (스트림): `https://image.novelai.net/ai/generate-image-stream`

### 지원 모델

| 모델 ID                         | 이름                             |
| ------------------------------- | -------------------------------- |
| nai-diffusion-5-full            | NAI Diffusion V5 Full            |
| nai-diffusion-5-curated         | NAI Diffusion V5 Curated         |
| nai-diffusion-4-5-curated       | NAI Diffusion V4.5 Curated       |
| nai-diffusion-4-5-full          | NAI Diffusion V4.5 Full (기본값) |
| nai-diffusion-4-curated-preview | NAI Diffusion V4 Curated         |
| nai-diffusion-4-full            | NAI Diffusion V4 Full            |
| nai-diffusion-3                 | NAI Diffusion V3 (Anime)         |
| nai-diffusion-furry-3           | NAI Diffusion Furry V3           |

- 모델 메타데이터·기능 판별은 `src/lib/nai-models.ts` (`NAI_MODELS`, `supportsVibe/supportsPrecise/usesMultipartRequest/defaultSkipCfgAboveSigma`)
- **생성 옵션** (`parameters` JSON, 파라미터 패널 `ParameterForm`, 순수 로직은 `nai-models.ts`):
  - SMEA `smea` / DYN `smeaDyn` → `sm` / `sm_dyn` (V3 프로파일만 표시·전송, `sm = smea || smeaDyn`, ddim 샘플러면 둘 다 false + UI 비활성)
  - VAR+ `varietyPlus` → `skip_cfg_above_sigma` (미설정 기본: v4/v4.5 on, v3 off. on: v4.5=58, v4/v3=19. off: v4/v4.5=null, v3=0. V5 생략, Precise 사용 시 null)
  - DECRISP `decrisp` → `dynamic_thresholding` (V5는 항상 false, 토글 숨김)
  - Seed Fix: `seed != null`
  - Rnd Res `randomResolution` → 이미지마다 832×1216 / 1216×832 / 1024×1024 중 무작위(`pickRandomResolution`, `generation.ts` 루프), 실제 width/height가 이미지 metadata.parameters에 저장됨
- **V5**: 요청이 JSON 본문이 아니라 `multipart/form-data`의 `request` 파트(JSON Blob, filename `blob`)로 전송됨 (Content-Type 헤더 수동 지정 금지, `buildNaiRequestInit` in `nai-request.ts`). `skip_cfg_above_sigma` 키 생략 (V4.5=58, V4=19, V3=0). 응답은 동일한 ZIP. **Vibe Transfer / Precise Reference 미지원** (Precise는 V4.5 전용, V5에서 vibe 선택 시 job 실패)

### 인증

- `Authorization: Bearer ${token}` 헤더
- **API 키는 UI 설정 화면에서 사용자가 입력**, 서버 DB에 저장

### 응답

- **ZIP 형식**으로 이미지 데이터 반환 (fflate로 압축 해제)
- ZIP 압축 해제 후 이미지 파일 추출하여 `data/images/{projectId}/`에 저장

## DB 스키마 (Drizzle ORM) — 42개 테이블 (캐릭터 파츠 8개·에이전트 3개·태그 캐시 2개 등은 각 절 참고)

### projects

| 컬럼               | 타입                           | 설명                                               |
| ------------------ | ------------------------------ | -------------------------------------------------- |
| id                 | integer (PK, autoincrement)    |                                                    |
| name               | text (NOT NULL)                |                                                    |
| description        | text                           |                                                    |
| general_prompt     | text (DEFAULT '')              | 플레이스홀더 포함                                  |
| negative_prompt    | text (DEFAULT '')              |                                                    |
| parameters         | text (DEFAULT '{}')            | JSON. model, steps, cfg, sampler, width, height 등 |
| thumbnail_image_id | integer                        | 대표 썸네일 이미지 ID                              |
| created_at         | text (DEFAULT datetime('now')) |                                                    |
| updated_at         | text (DEFAULT datetime('now')) |                                                    |

### characters

| 컬럼          | 타입                             | 설명                           |
| ------------- | -------------------------------- | ------------------------------ |
| id            | integer (PK, autoincrement)      |                                |
| project_id    | integer (FK → projects, CASCADE) |                                |
| slot_index    | integer (DEFAULT 0)              | UNIQUE(project_id, slot_index) |
| name          | text (NOT NULL)                  |                                |
| char_prompt   | text (NOT NULL, DEFAULT '')      | 플레이스홀더 포함              |
| char_negative      | text (NOT NULL, DEFAULT '')      | 캐릭터별 네거티브 프롬프트     |
| library_character_id | integer (FK → library_characters, SET NULL) | 연결 라이브러리 캐릭터 |
| outfit_item_ids    | text (DEFAULT '[]')              | JSON OutfitEntry[] (기본 의상·헤어) |
| axis_values        | text (DEFAULT '{}')              | JSON 로컬 축 기본값            |
| position           | text                             | JSON PositionSpec (NULL = ai)  |
| appearance         | text (NOT NULL, DEFAULT 'all')   | 'all' \| 'selected' (씬별 등장 기본값) |
| loras              | text (NOT NULL, DEFAULT '[]')    | JSON LoraEntry[] (캐릭터 로라, 라이브러리 연결 시 무시; 0025) |
| created_at         | text                             |                                |
| updated_at         | text                             |                                |

### scene_packs

| 컬럼        | 타입                        | 설명 |
| ----------- | --------------------------- | ---- |
| id          | integer (PK, autoincrement) |      |
| name        | text (NOT NULL)             |      |
| description | text                        |      |
| created_at  | text                        |      |
| updated_at  | text                        |      |

### scenes

| 컬럼          | 타입                                | 설명                        |
| ------------- | ----------------------------------- | --------------------------- |
| id            | integer (PK, autoincrement)         |                             |
| scene_pack_id | integer (FK → scene_packs, CASCADE) |                             |
| name          | text (NOT NULL)                     | UNIQUE(scene_pack_id, name) |
| description   | text                                |                             |
| placeholders  | text (DEFAULT '{}')                 | JSON. 플레이스홀더 기본값   |
| axis_values   | text (DEFAULT '{}')                 | JSON. 전역 축 기본값        |
| loras         | text (NOT NULL, DEFAULT '[]')       | JSON LoraEntry[] (템플릿 씬 로라, 적용 시 복사; 0025) |
| sort_order    | integer (DEFAULT 0)                 |                             |
| created_at    | text                                |                             |
| updated_at    | text                                |                             |

### project_scene_packs

| 컬럼          | 타입                                 | 설명        |
| ------------- | ------------------------------------ | ----------- |
| id            | integer (PK, autoincrement)          |             |
| project_id    | integer (FK → projects, CASCADE)     |             |
| scene_pack_id | integer (FK → scene_packs, SET NULL) | 원본 추적용 |
| name          | text (NOT NULL)                      | 프로젝트 내 고유 (UI/서버 검증) |
| sort_order    | integer (NOT NULL, DEFAULT 0)        | 팩 순서 (마이그레이션 0014, id 순으로 백필) |
| created_at    | text                                 |             |

### project_scenes

| 컬럼                  | 타입                                        | 설명                                      |
| --------------------- | ------------------------------------------- | ----------------------------------------- |
| id                    | integer (PK, autoincrement)                 |                                           |
| project_scene_pack_id | integer (FK → project_scene_packs, CASCADE) |                                           |
| source_scene_id       | integer (FK → scenes, SET NULL)             | 원본 추적용                               |
| name                  | text (NOT NULL)                             | UNIQUE(project_scene_pack_id, name)       |
| placeholders          | text (DEFAULT '{}')                         | JSON. general_prompt용. 스냅샷, 편집 가능 |
| axis_values           | text (DEFAULT '{}')                         | JSON. 전역 축 값                          |
| loras                 | text (NOT NULL, DEFAULT '[]')               | JSON LoraEntry[] (씬 로라; 0025)          |
| style                 | text                                        | JSON StyleChoice (이 씬만 그림체, NULL = 프로젝트 따름; 0026) |
| lora_off              | text (NOT NULL, DEFAULT '[]')               | JSON 이름 배열 (이 씬에서 끈 프로젝트 로라; 0025) |
| thumbnail_image_id    | integer                                     | 대표 썸네일 이미지 ID                     |
| sort_order            | integer (DEFAULT 0)                         |                                           |
| created_at            | text                                        |                                           |
| updated_at            | text                                        |                                           |

### character_scene_overrides

| 컬럼                                   | 타입                                   | 설명                             |
| -------------------------------------- | -------------------------------------- | -------------------------------- |
| id                                     | integer (PK, autoincrement)            |                                  |
| project_scene_id                       | integer (FK → project_scenes, CASCADE) |                                  |
| character_id                           | integer (FK → characters, CASCADE)     |                                  |
| placeholders                           | text (DEFAULT '{}')                    | JSON. char_prompt용 플레이스홀더 |
| axis_values                            | text (DEFAULT '{}')                    | JSON. 로컬 축 오버라이드         |
| outfit_item_ids                        | text                                   | JSON OutfitEntry[] (NULL = 기본 의상) |
| position                               | text                                   | JSON. 씬 위치 오버라이드 (NULL = inherit) |
| presence                               | text                                   | NULL(기본 따름) \| 'on' \| 'off' \| 'replace' |
| replace_prompt / replace_negative      | text                                   | presence = 'replace'일 때 대신 쓰는 프롬프트/네거티브 |
| hair                                   | text                                   | JSON SceneHair: NULL(따름) \| `{id,vars?}` \| `"none"` (0032) |
| UNIQUE(project_scene_id, character_id) |                                        |                                  |

### generation_batches

| 컬럼        | 타입                                    | 설명                                           |
| ----------- | --------------------------------------- | ---------------------------------------------- |
| id          | integer (PK, autoincrement)             |                                                |
| project_id  | integer (FK → projects, SET NULL)       |                                                |
| label       | text (NOT NULL)                         | 배치 라벨                                      |
| queue_order | integer (NOT NULL)                      | 큐 내 순서                                     |
| status      | text (DEFAULT 'pending')                | pending, running, completed, failed, cancelled |
| created_at  | text                                    |                                                |

### generation_jobs

| 컬럼                | 타입                                        | 설명                                           |
| ------------------- | ------------------------------------------- | ---------------------------------------------- |
| id                  | integer (PK, autoincrement)                 |                                                |
| project_id          | integer (FK → projects, CASCADE)            |                                                |
| project_scene_id    | integer (FK → project_scenes, CASCADE)      |                                                |
| source_scene_id     | integer (FK → scenes, SET NULL)             |                                                |
| batch_id            | integer (FK → generation_batches, CASCADE)  | 소속 배치                                      |
| queue_order         | integer (DEFAULT 0)                         | 배치 내 순서                                   |
| resolved_prompts    | text (NOT NULL)                             | JSON. 최종 합성 프롬프트 전체                  |
| resolved_parameters | text (NOT NULL)                             | JSON                                           |
| total_count         | integer (DEFAULT 1)                         |                                                |
| completed_count     | integer (DEFAULT 0)                         |                                                |
| status              | text (DEFAULT 'pending')                    | pending, running, completed, failed, cancelled |
| error_message       | text                                        | 실패 시 에러 메시지                            |
| created_at          | text                                        |                                                |
| updated_at          | text                                        |                                                |

### generated_images

| 컬럼              | 타입                                    | 설명                                  |
| ----------------- | --------------------------------------- | ------------------------------------- |
| id                | integer (PK, autoincrement)             |                                       |
| job_id            | integer (FK → generation_jobs, CASCADE) |                                       |
| project_id        | integer (FK → projects, CASCADE)        |                                       |
| project_scene_id  | integer (FK → project_scenes, CASCADE)  |                                       |
| source_scene_id   | integer (FK → scenes, SET NULL)         | 글로벌 씬 기준 크로스 프로젝트 조회용 |
| file_path         | text (NOT NULL)                         | 로컬 저장 경로                        |
| thumbnail_path    | text                                    |                                       |
| has_alpha         | integer (NOT NULL, DEFAULT 0)           | 원본 자체가 유의미한 알파를 갖는지 여부 (0033) |
| cutout_path       | text                                    | ONNX 배경 제거 투명 PNG 경로 (0033)   |
| cutout_thumbnail_path | text                                | 투명본 썸네일 경로 (0033)             |
| seed              | integer                                 |                                       |
| metadata          | text (DEFAULT '{}')                     | JSON                                  |
| is_favorite       | integer (DEFAULT 0)                     | 0 or 1                                |
| rating            | integer                                 | 1~5                                   |
| memo              | text                                    |                                       |
| tournament_wins   | integer (DEFAULT 0)                     | 토너먼트 승수                         |
| tournament_losses | integer (DEFAULT 0)                     | 토너먼트 패수                         |
| created_at        | text                                    |                                       |

### tags

| 컬럼 | 타입                        | 설명 |
| ---- | --------------------------- | ---- |
| id   | integer (PK, autoincrement) |      |
| name | text (NOT NULL, UNIQUE)     |      |

### image_tags

| 컬럼     | 타입                                     | 설명    |
| -------- | ---------------------------------------- | ------- |
| image_id | integer (FK → generated_images, CASCADE) | 복합 PK |
| tag_id   | integer (FK → tags, CASCADE)             | 복합 PK |

- 태그는 **사용자가 직접 수동으로** 이미지에 부여

### tournament_matches

| 컬럼             | 타입                                     | 설명                                     |
| ---------------- | ---------------------------------------- | ---------------------------------------- |
| id               | integer (PK, autoincrement)              |                                          |
| project_scene_id | integer (FK → project_scenes, CASCADE)   |                                          |
| image1_id        | integer (FK → generated_images, CASCADE) |                                          |
| image2_id        | integer (FK → generated_images, CASCADE) |                                          |
| result           | text (NOT NULL)                          | 'left', 'right', 'both_win', 'both_lose' |
| created_at       | text                                     |                                          |

### prompt_bundles

| 컬럼               | 타입                        | 설명              |
| ------------------ | --------------------------- | ----------------- |
| id                 | integer (PK, autoincrement) |                   |
| name               | text (NOT NULL, UNIQUE)     |                   |
| description        | text                        |                   |
| kind               | text (NOT NULL, DEFAULT 'text') | 'text' | 'wildcard' (마이그레이션 0021) |
| preview_path       | text                        | "텍스트 번들로 저장" 업로드 미리보기 `data/bundle-previews/<id>.webp` |
| wildcard_mode      | text (NOT NULL, DEFAULT 'random') | 와일드카드 기본 모드 'random' / 'sequential' |
| content            | text (NOT NULL, DEFAULT '') | 번들 프롬프트     |
| thumbnail_image_id | integer                     | 대표 썸네일       |
| created_at         | text                        |                   |
| updated_at         | text                        |                   |

### bundle_tags

| 컬럼 | 타입                        | 설명 |
| ---- | --------------------------- | ---- |
| id   | integer (PK, autoincrement) |      |
| name | text (NOT NULL, UNIQUE)     |      |

### bundle_tag_assignments

| 컬럼      | 타입                                     | 설명    |
| --------- | ---------------------------------------- | ------- |
| bundle_id | integer (FK → prompt_bundles, CASCADE)   | 복합 PK |
| tag_id    | integer (FK → bundle_tags, CASCADE)      | 복합 PK |

### tag_bookmarks

| 컬럼               | 타입                        | 설명         |
| ------------------ | --------------------------- | ------------ |
| id                 | integer (PK, autoincrement) |              |
| name               | text (NOT NULL, UNIQUE)     |              |
| memo               | text                        |              |
| thumbnail_image_id | integer                     | 대표 썸네일  |
| created_at         | text                        |              |
| updated_at         | text                        |              |

### tag_bookmark_images

| 컬럼             | 타입                                   | 설명                    |
| ---------------- | -------------------------------------- | ----------------------- |
| id               | integer (PK, autoincrement)            |                         |
| bookmark_id      | integer (FK → tag_bookmarks, CASCADE)  |                         |
| source           | text (NOT NULL)                        | 'gallery' or 'upload'   |
| gallery_image_id | integer                                | 갤러리 이미지 참조      |
| file_path        | text (NOT NULL)                        |                         |
| thumbnail_path   | text                                   |                         |
| sort_order       | integer (DEFAULT 0)                    |                         |
| created_at       | text                                   |                         |

### tag_bookmark_tags

| 컬럼 | 타입                        | 설명 |
| ---- | --------------------------- | ---- |
| id   | integer (PK, autoincrement) |      |
| name | text (NOT NULL, UNIQUE)     |      |

### tag_bookmark_tag_assignments

| 컬럼        | 타입                                      | 설명    |
| ----------- | ----------------------------------------- | ------- |
| bookmark_id | integer (FK → tag_bookmarks, CASCADE)     | 복합 PK |
| tag_id      | integer (FK → tag_bookmark_tags, CASCADE) | 복합 PK |

### image_bundles

| 컬럼      | 타입                                     | 설명    |
| --------- | ---------------------------------------- | ------- |
| image_id  | integer (FK → generated_images, CASCADE) | 복합 PK |
| bundle_id | integer (FK → prompt_bundles, CASCADE)   | 복합 PK |

### reference_images

| 컬럼                   | 타입                                | 설명                                           |
| ---------------------- | ----------------------------------- | ---------------------------------------------- |
| id                     | integer (PK, autoincrement)         |                                                |
| project_id             | integer (FK → projects, CASCADE)    | null = Quick Generate                          |
| type                   | text (NOT NULL)                     | 'vibe' \| 'precise' \| 'snapref'               |
| file_path              | text (NOT NULL)                     | 원본 이미지 경로                               |
| thumbnail_path         | text                                |                                                |
| processed_path         | text                                | precise: 리사이즈+레터박싱 이미지              |
| encoded_vibe_path      | text                                | vibe: 인코딩된 .bin 파일 경로                  |
| encoded_model          | text                                | vibe: 인코딩에 사용한 모델                     |
| strength               | real (NOT NULL, DEFAULT 0.6)        |                                                |
| information_extracted   | real (NOT NULL, DEFAULT 1.0)        | vibe only                                      |
| fidelity               | real (NOT NULL, DEFAULT 1.0)        | precise only                                   |
| reference_mode         | text (NOT NULL, DEFAULT 'character&style') | precise: character/style/character&style |
| sort_order             | integer (NOT NULL, DEFAULT 0)       |                                                |
| enabled                | integer (NOT NULL, DEFAULT 1)       |                                                |
| created_at             | text                                |                                                |
| updated_at             | text                                |                                                |

### comfy_workflows (마이그레이션 0024)

| 컬럼       | 타입                        | 설명                                                   |
| ---------- | --------------------------- | ------------------------------------------------------ |
| id         | integer (PK, autoincrement) | 프로젝트/Quick parameters의 `comfyWorkflowId`          |
| uid        | text (NOT NULL, UNIQUE)     | 워크플로 번호표 (`extra.studio87.id`)                   |
| path       | text                        | 마지막으로 본 경로 (워크플로 폴더 기준, `/` 구분)        |
| name       | text                        | 표시 이름 (`.json` 제외, 하위 폴더는 `폴더 / 이름`)     |
| created_at / updated_at | text           |                                                        |

### loras (마이그레이션 0025)

| 컬럼               | 타입                            | 설명                                                              |
| ------------------ | ------------------------------- | ----------------------------------------------------------------- |
| id                 | integer (PK, autoincrement)     |                                                                   |
| name               | text (NOT NULL, UNIQUE)         | ComfyUI loras 폴더 기준 상대 경로 (Windows면 `\` 구분, `LoraLoader.lora_name`과 같은 문자열) |
| triggers           | text (NOT NULL, DEFAULT '[]')   | JSON `[{text, defaultOn, source: 'meta'\|'tags'\|'user'}]` (순서 = 칩 순서) |
| default_strength   | real (NOT NULL, DEFAULT 1)      | 새 줄의 강도                                                      |
| memo               | text                            |                                                                   |
| thumbnail_image_id | integer                         | 지정 썸네일 (없으면 파일 썸네일)                                  |
| meta_read_at       | text                            | safetensors 헤더를 읽은 시각                                      |
| created_at / updated_at | text                       |                                                                   |

### image_loras (마이그레이션 0025)

| 컬럼      | 타입                                     | 설명                         |
| --------- | ---------------------------------------- | ---------------------------- |
| image_id  | integer (FK → generated_images, CASCADE) | 복합 PK                      |
| lora_name | text (NOT NULL)                          | 복합 PK, 인덱스 (갤러리 `?lora=`) |
| strength  | real (NOT NULL)                          | 실제 적용 강도               |

- ComfyUI 이미지만 기록. 그 외 0025 컬럼: `library_characters.loras`(라이브러리 캐릭터 로라), 위 표의 `characters.loras`·`scenes.loras`·`project_scenes.loras`/`lora_off`. 프로젝트·Quick 로라는 컬럼 없이 `parameters.loras`

### styles (마이그레이션 0026, engine 0030)

| 컬럼               | 타입                            | 설명                                              |
| ------------------ | ------------------------------- | ------------------------------------------------- |
| id                 | integer (PK, autoincrement)     | StyleChoice `ids`의 값                            |
| name               | text (NOT NULL, UNIQUE)         |                                                   |
| prompt             | text (NOT NULL, DEFAULT '')     | 일반 프롬프트 맨 앞에 붙음                        |
| negative           | text (NOT NULL, DEFAULT '')     | 네거티브 뒤에 붙음                                |
| params             | text                            | JSON StyleParams (NULL = 없음; 그 엔진의 샘플러 키만) |
| loras              | text (NOT NULL, DEFAULT '[]')   | JSON LoraEntry[] (ComfyUI 그림체만, NovelAI = `[]`) |
| engine             | text (NOT NULL, DEFAULT 'nai')  | 'nai' \| 'comfyui' (0030) — 그 엔진 작업에만 적용 |
| thumbnail_image_id | integer                         | 지정 썸네일                                       |
| preview_path       | text                            | 업로드 미리보기 `data/style-previews/<id>.webp`   |
| sort_order         | integer (NOT NULL, DEFAULT 0)   |                                                   |
| created_at / updated_at | text                       |                                                   |

### image_styles (마이그레이션 0026)

| 컬럼     | 타입                                     | 설명                         |
| -------- | ---------------------------------------- | ---------------------------- |
| image_id | integer (FK → generated_images, CASCADE) | 복합 PK                      |
| style_id | integer (FK → styles, CASCADE)           | 복합 PK, 인덱스 (갤러리 `?style=`) |

- 프로젝트·Quick 그림체는 컬럼 없이 `parameters.style`(StyleChoice), 씬은 `project_scenes.style`

### settings (앱 설정 저장용)

| 컬럼       | 타입            | 설명                                            |
| ---------- | --------------- | ----------------------------------------------- |
| key        | text (PK)       | 설정 키 (예: 'nai_api_key', 'generation_delay', 'generation_delay_jitter', 'comfy_dir', 'comfy_url', 'comfy_samplers_cache', 'quick_postprocess', 'agent_*') |
| value      | text (NOT NULL) | 설정 값                                         |
| updated_at | text            |                                                 |

## 인덱스

- characters: (project_id)
- scenes: (scene_pack_id)
- project_scene_packs: (project_id)
- project_scenes: (project_scene_pack_id)
- character_scene_overrides: (project_scene_id), (character_id)
- generation_batches: (status, queue_order)
- generation_jobs: (status), (project_id), (project_scene_id), (batch_id, queue_order)
- generated_images: (project_id), (project_scene_id), (source_scene_id), (is_favorite), (job_id), (project_id, created_at), (is_favorite, created_at)
- image_tags: (tag_id)
- tournament_matches: (project_scene_id), (image1_id), (image2_id)
- bundle_tag_assignments: (tag_id)
- tag_bookmark_images: (bookmark_id)
- tag_bookmark_tag_assignments: (tag_id)
- image_bundles: (bundle_id)
- reference_images: (project_id), (project_id, type)

## 프로젝트 삭제 정책

- 프로젝트 삭제 시 **생성된 이미지 파일은 기본 보존** (DB 레코드만 CASCADE 삭제, 파일 유지). 확인 다이얼로그의 체크박스 "이미지 파일도 디스크에서 삭제 (N장)"로 선택. `deleteProject({ id, deleteFiles })`, 기본 `false`
- **프로젝트 씬 팩 제거**: `removeProjectScenePack({ id, deleteFiles })`, 기본 `false` (현재 UI 호출부 없음)
- **씬 삭제 / 프로젝트 삭제 / 씬 팩 제거는 모두 같은 정책** (공용 `DeleteFilesOption` 체크박스, 기본 해제). 씬 삭제 (레일/보드 메뉴의 단일 삭제, 선택 모드의 일괄 삭제): 확인 다이얼로그의 체크박스 "이미지 파일도 디스크에서 삭제 (N장)"로 선택
  - 기본값은 **해제 = 파일 보존**. 서버 함수 `deleteProjectScene({ id, deleteFiles })` / `bulkDeleteProjectScenes({ ids, deleteFiles })`의 `deleteFiles` 기본값은 `false`
  - 보존된 파일은 DB에 없는 고아 파일이 되며 설정 › 스토리지의 고아 파일 정리로 나중에 삭제 가능 (다이얼로그 힌트에 안내)
  - 단일 이미지 삭제(갤러리/상세)는 기존대로 파일도 삭제

## ComfyUI 엔진

- 스펙: `docs/superpowers/specs/2026-12-19-comfyui-engine-design.md`, SnapRef 스펙 `docs/superpowers/specs/2026-12-21-comfy-snapref-design.md` (gitignored, 작업 폴더에만). 생성 흐름(프로젝트·씬·캐릭터·번들·큐·갤러리)은 그대로, 엔진만 사용자가 등록한 ComfyUI 워크플로로 바꾼다. 엔진이 NAI(또는 `engine` 없음)이면 기존 동작 그대로
- **노드 묶음** `comfy-nodes/ComfyUI-87studio/` (버전 `STUDIO87_NODES_VERSION = 3` = Python `__version__`): `Studio87Input`(카테고리 `87 Studio`, 위젯 `prompt, negative, characters, seed, width, height, steps, cfg, cfg_rescale, sampler, scheduler` = 테스트 값, 출력 핀 13개 고정 순서 `prompt, negative, combined_prompt, combined_negative, characters, seed, width, height, steps, cfg, cfg_rescale, sampler, scheduler`), `Studio87Output`(OUTPUT_NODE, temp 폴더에 `87studio_` PNG, ui `studio87_images`(+ 미리보기용 `images`)), `Studio87Lora`(v2+, 표시 이름 `87 Studio LoRA`, 입력 `model`(필수)·`clip`(선택), 위젯 `loras` = 87-studio가 보내는 JSON `[{name, strength}]`, 출력 `MODEL, CLIP`, 로드 캐시는 (경로, mtime) 키 + 마지막 실행에 쓴 로라만 유지; 항목마다 `folder_paths.get_full_path('loras', name)` → 없으면 `LoRA not found: <name>` 실행 오류, 강도 0은 건너뜀, 모델·clip 같은 강도), **`Studio87Reference`**(v3, 표시 이름 `87 Studio Reference`, 입력 `model`(필수)·`vae`(필수)·`clip`(선택 — Anima 필수, MOSS 생략 가능), 위젯 `adapter`(`auto` + Anima 어댑터 + `moss:<name>`)·`references`(JSON), 출력 `MODEL`; `references`가 비었거나 비활성이면 `(model,)` 즉시 패스스루, 활성이면 모델 계열 자동 판별 후 설치된 `SnapRefSimple`(Anima, 최대 8장) 또는 `SnapRefMossAdvanced`(MOSS-Image, 최대 4장 + 알파→MASK)에 위임). 화면 확장 `web/studio87.js`가 `ComfyWorkflow.prototype.save`를 감싸 저장(Ctrl+S·메뉴·다른 이름으로·자동 저장)마다 `extra.studio87 = {id, path, api(graphToPrompt().output), fingerprint, version, controls}`를 같은 파일에 기록(87 입력 노드가 루트·서브그래프 정의 어디에도 없으면 graphToPrompt 없이 바로 통과, 아무것도 안 바꿈). `Studio87Output` PNG는 ComfyUI 기본 압축(compress_level 4). fingerprint 규칙은 `web/studio87-fingerprint.js`(87-studio `src/lib/comfy-fingerprint.ts`가 재사용, 테스트 벡터 `fingerprint.vectors.json`)
- **설정 › ComfyUI** (`comfy-settings-card.tsx`): 폴더(`comfy_dir`, main.py 폴더 또는 그 위 폴더 → 정규화, 서버 폴더 찾아보기), 주소(`comfy_url`, 기본 `http://127.0.0.1:8188`, 연결 점 + 버전), 87 노드(설치 = `custom_nodes/ComfyUI-87studio/` 폴더만 지운 뒤 앱 내장 폴더를 복사(옛 파일 안 남음) — 87-studio가 ComfyUI 폴더에 쓰는 유일한 경우; 상태 설치 안 됨/설치됨 vN/업데이트 있음/로드 안 됨), **SnapRef 상태 행**(읽기 전용: Anima SnapRef / SnapRef Moss 설치 여부 및 감지된 어댑터 수 표시, 자동 설치 안 함), 워크플로 목록(상태 배지·⋯ 등록 해제 — 파일은 그대로) + ＋ 등록(워크플로 폴더 트리, 87 노드 있음/없음/이미 등록됨/복사본 칩, 문제가 있으면 이유 + "그래도 등록"(없는 값만 있으면 경고 토스트와 함께 바로 등록); `extra.studio87`이 없는 파일은 번호표가 없어 등록 불가 — "ComfyUI에서 열어 저장해 주세요", 87 노드가 아예 없으면 그 이유 목록)
- **동기화**: 워크플로는 경로가 아니라 `uid`(번호표)로 추적 — 마지막 경로에 같은 uid가 있으면 그 파일, 없으면 워크플로 폴더 전체에서 같은 uid(최신 수정 파일)를 찾아 경로·이름 갱신(이름 변경/이동/복원 자동 반영), 없으면 "파일 없음". 같은 uid가 두 파일이면 다른 쪽은 "복사본(번호표 중복)". 검사(`checkWorkflow`): 87 노드 없음 > 저장 필요(`extra.studio87` 없음 / fingerprint 불일치) > ComfyUI에 없는 노드 > 정상. 부가 정보로 `hasLoraNode`, `hasRefNode`, `refBackendHint`('anima'|'moss'|'unknown'), `refDefaultAdapter`를 함께 산출(상태에는 영향 없음). 없는 COMBO 값(`badValue`)은 **경고만**(상태는 정상 + issues, `hasWarnings`; 노란 "경고: 없는 값…" 배지·목록 + "생성은 할 수 있어요" 안내, 설정 목록·Params·등록 토스트) — ComfyUI가 VALIDATE_INPUTS 노드(LoadImage `pasted/…` 등)의 목록 검사를 건너뛰므로 막지 않고 실행 시 `/prompt` 검증에 맡김; ComfyUI 연결 안 됨이면 파일 기반 검사만(정상 + offline). 확인 시점 = 설정·Params·워크플로 Select 열 때, Generate/Retry 때 (폴더 감시 없음)
- **Params & Refs**(워크스페이스·Quick 공용 `ParameterForm`, `ComfyReferencePanel`): 맨 위 엔진 Segmented(`engine`, NovelAI 선택 = 키 삭제), ComfyUI면 모델 대신 워크플로 Select(`comfyWorkflowId`) + 상태, 87 입력에서 연결 안 된 핀의 항목은 흐림 "이 워크플로에선 안 쓰임", Sampler/Scheduler는 ComfyUI KSampler 목록(`comfySampler`/`comfyScheduler`, 첫 항목 "워크플로 값" = 보내지 않음), UC 프리셋·SMEA/DYN·VAR+·DECRISP 숨김, Chars 탭 위치 안내 한 줄. **Refs 탭**은 ComfyUI에서도 활성화되어 `ComfyReferencePanel`(`None | SnapRef` 토글, `reference_images` `type = 'snapref'`, 설정 `parameters.comfyReference` `{enabled, fidelity, strength, twoCharacters, background, adapter}`, `/snapref/adapters`·`/snapref_moss/status` 진단 연동, `Studio87Reference` 없는 워크플로 경고 배너, 상한 초과 카드 안내, 순수 로직 `src/lib/comfy-refs.ts`)을 표시. 워크플로가 정상이 아니면 Generate 비활성 + 이유 한 줄(연결만 안 된 경우는 허용 → 큐 오류 배너)
- **생성 경로**: Generate 시 `attachComfySnapshot`이 재검사 후 `resolved_parameters.comfy`(`{workflowId, uid, name, path, api, inputNodeId, outputNodeIds, connectedPins, controls, workflow}`; `workflow` = 저장 그래프에서 `extra.studio87`을 뺀 것(`pngWorkflow`) → `/prompt`의 `extra_data.extra_pnginfo.workflow`로 ComfyUI Run처럼 전송) 및 활성 SnapRef 설정/목록 스냅샷 `resolved_parameters.comfyRefs` 저장 — 이후 ComfyUI 수정은 대기 중 작업에 영향 없음. 비정상이면 `COMFY_WORKFLOW_NOT_READY:<issues JSON>` → 토스트 "워크플로를 실행할 수 없어요". Retry(배너 재시도·retryBatch·retryJob)는 `refreshComfySnapshot`으로 최신 저장본 사본으로 갱신(바뀌면 토스트 "최신 워크플로로 다시 시도했어요"; 같은 uid + 같은 옛 api 사본을 가진 **대기(pending) 작업도 함께** 새 사본으로 — `propagateComfySnapshot`/`refreshedPendingParams`(comfy-sync.ts), 진행 중·완료·취소 작업은 그대로), 비정상이면 실패 유지 + 배너에 읽을 수 있는 이유. `processJob`(generation.ts)은 와일드카드·그림체·Rnd Res 등 이미지별 값을 같이 계산한 뒤 `runComfyImage`로 분기: 활성 `comfyRefs`가 있고 워크플로에 `Studio87Reference` 노드가 있으면 참조 이미지를 `POST /upload/image`(`type=temp`, `subfolder=87studio_refs`, `(comfyUrl, sha256)` 메모리 캐시)로 업로드해 모든 `Studio87Reference` 노드의 `references` 입력에 JSON 주입(비활성/없으면 `""` 패스스루), 87 입력 값 설정(프롬프트·캐릭터는 `naiToSd`로 NAI → SD 문법 변환, 크기·steps·cfg·cfg_rescale이 비어 있으면 Params 표시 기본값 832×1216·28·5·0을 보냄(`comfyNumericValues`), sampler/scheduler는 정했을 때만), `controls`(control after generate)는 실행마다 적용(randomize 새 값, increment/decrement = 저장값 ± 이미지 인덱스), `/prompt` → `/history` 1초 폴링(30분 타임아웃, 10회마다 `GET /queue`에 없고 history도 없으면 "ComfyUI 대기열에서 이 작업이 사라졌어요 (ComfyUI에서 지운 것 같아요)", ComfyUI에서 중단(`execution_interrupted`)은 "ComfyUI에서 실행이 중단됐어요" — 우리 취소/일시정지는 실패 아님) → 87 출력 노드 이미지 `/view` → 기존 저장 경로(실행 1회에 여러 장이면 모두 저장, 파일명 `…_<n>.png`, 진행은 실행 1회 = 1). ComfyUI 작업 앞에서는 딜레이 없음, NAI API 키 검사·NAI 참조 이미지 없음. 일시정지/취소 시 진행 중 ComfyUI 실행은 `/interrupt`로 즉시 중단(이미지 버림, 실패 아님 — NAI는 기존처럼 완료 대기)
- 오류 문구(큐 배너): "ComfyUI에 연결할 수 없어요 (주소)", "ComfyUI에서 실행이 중단됐어요", "ComfyUI 대기열에서 이 작업이 사라졌어요 (…)", node_errors → "노드 #7 LoraLoader: lora_name 'x' 없음"(첫 3개), 실행 오류 → "노드 #12 KSampler: 메시지", "87 Studio 출력 노드에서 이미지가 나오지 않았어요", "30분 안에 끝나지 않아 중단했어요"
- **이미지 metadata**: `engine: 'comfyui'`, `comfy: {workflowId, workflowName, workflowPath, promptId, sentPrompts(변환 후), controlValues}`, `prompts`(87 문법), `parameters`(실제 쓰인 값, ComfyUI sampler 이름; 87 입력에서 연결 안 된 핀의 값은 뺌. 87 시드 핀이 연결 안 됐으면 `recordedSeed`가 controls의 첫 seed/noise_seed 값을 `parameters.seed`·`generated_images.seed`·파일명에 기록, 그것도 없으면 seed 생략), `characterPositions`, `loras`(적용된 로라 `[{name, strength, triggers, from, character?, bundle?}]`, 그림체 로라의 `bundle` = 그림체 이름), SnapRef 사용 시 `referenceMode: 'snapref'` 및 `references: { snapref: { backend, adapter, fidelity, strength, twoCharacters, background, items } }` 등. 이미지 상세 "ComfyUI · 워크플로 이름" + "ComfyUI가 쓴 값" + SnapRef 참조 정보 표시. 그림체로 저장 시 sampler/scheduler는 그림체의 ComfyUI 값(`comfySampler`/`comfyScheduler`)으로
- 캐릭터 목록 JSON(`characters` 핀): 씬에 등장하는 캐릭터만 Chars 순서 `[{name, prompt, negative, position: {x,y}|null}]`, 위치는 이미지마다 `resolveCharacterPositions`(전원 AI면 null, V3 규칙 없음)
- 테스트: 순수 로직 `src/lib/__tests__/comfy-*.test.ts`, `nai-to-sd.test.ts` (픽스처 `src/lib/__tests__/fixtures/comfy/`), 서버 `src/server/services/__tests__/comfy-{workflows,http,snapshot}.test.ts`
- **스모크** (실제 ComfyUI 없이): `fake-comfy.mjs` + `comfy.mjs`
  ```bash
  runtime/node/node.exe scripts/demo/seed.mjs --out demo-mock
  NAI_MOCK=1 NAI_MOCK_DELAY_MS=1500 STUDIO_DATA_DIR=$PWD/demo-mock/data runtime/node/node.exe node_modules/vite/bin/vite.js dev --port 3100 --strictPort
  runtime/node/node.exe scripts/smoke/fake-comfy.mjs --port 8199
  PW_CORE=<playwright-core> runtime/node/node.exe scripts/smoke/comfy.mjs http://127.0.0.1:3100 demo-mock/data/studio.db
  ```
  fake-comfy의 `--log`(기본 OS 임시 폴더)·dev 서버 로그는 **레포 밖**에 두고, 스모크 도중 레포 파일(문서 포함)을 고치지 않는다 — vite 루트 안의 모듈 아닌 파일(`.jsonl`·`.md` 등)이 바뀌면 dev 서버가 full-reload를 보내 열린 페이지가 새로고침됨(토스트·대화상자 확인이 깨짐)
- **실제 ComfyUI 확인**은 테스트 인스턴스만(`node scripts/comfy-test-instance.mjs start`, 8189, 임시 폴더, `--cpu`). 사용자의 ComfyUI(8188)에는 `POST /prompt` 금지(GET만), 사용자 ComfyUI 폴더는 바꾸지 않는다. 종료는 PID로만

## ComfyUI 로라 (LoRA)

- 스펙: `docs/superpowers/specs/2026-12-20-comfy-loras-design.md`, 계획 `docs/superpowers/plans/2026-12-20-comfy-loras.md` (gitignored). **ComfyUI 엔진에서만 적용**, NovelAI(또는 `engine` 없음)이면 요청·metadata·파일은 이전과 같음(로라·트리거 없음, `@{sl:s<id>}` 마커만 제거)
- **로라 줄** (모든 위치 공통 `LoraEntry = {name, strength(-2~2, 소수 2자리), triggers(켠 키워드, 로라 정보의 키워드 순서)}`, `src/lib/loras.ts`): 공용 `LoraListEditor`(헤더 ＋ 로라 추가 = Popover+Command(폴더 그룹·썸네일·키워드), 줄 = 썸네일·이름·강도 Popover(숫자+슬라이더)·⋯(위/아래·정보 열기·삭제), 키워드 칩: 켠 것 = primary 소프트, 로라 정보에서 지운 켠 키워드는 흐린 "목록에 없음"(누르면 끔), `getLoraNames`가 목록을 알 때 없는 이름은 "파일 없음" 칩(모르면 경고 안 함)). 새 줄 = 기본 강도 + `defaultOn` 키워드 켬. 엔진 NovelAI면 섹션 흐림 + "ComfyUI 엔진에서만 적용돼요"(편집 가능)
- **위치**: 프로젝트(Params "프로젝트 로라", `parameters.loras`; Quick은 로컬 상태 parameters) · 캐릭터(Chars 탭 "캐릭터 로라" `characters.loras`, 라이브러리 연결 캐릭터는 `library_characters.loras` 읽기 전용 + "라이브러리에서 편집" → `/characters` 상세의 로라 칸; Quick 로컬 캐릭터도 같음) · 씬(SceneView "로라" 접이식 섹션 — 기본 접힘, localStorage `87studio-scene-loras-open:<projectId>`; 프로젝트 로라 흐린 목록 + 줄마다 "이 씬에서 끄기"(`lora_off`) + "이 씬 전용" `project_scenes.loras`; 선택 헤더 ⋯ "로라…" 일괄 `bulkSetSceneLoras`(추가·제거·프로젝트 로라 켬/끔, 한 트랜잭션)) · 씬 템플릿(Editor 키 목록 아래 접이식 "씬 로라" `scenes.loras`, 800ms 자동 저장/flush, 적용 시 `project_scenes.loras`로 복사, 변환은 반대) · 그림체(`/styles` 상세 접이식 "로라" `styles.loras`, ComfyUI 그림체만; Params에 고른 그림체의 로라를 읽기 전용으로 표시). 복제/복사(씬 복제·"현재 씬 값 복사"·캐릭터/프로젝트 복제·라이브러리 복제/분리)도 함께 복사, `lora_off`는 템플릿 제외
- **합치기** (이미지마다, `applyLorasToImage`/`mergeLoras`, 와일드카드 pick 뒤 생성 루프): 순서 = 프로젝트(씬에서 끈 것 제외) → 등장 캐릭터(Chars 순서, Off·Replace 제외) → 씬 → 그림체(이미지에 뽑힌 그림체 하나). 같은 이름은 처음 자리에 한 번, 강도 우선순위 씬 > 캐릭터 > 그림체 > 프로젝트. 로라가 있는 그림체는 일반 프롬프트 맨 앞에 `@{sl:s<styleId>}` 마커를 남겨 그 그림체의 로라만 들어감
- **트리거 자리**: 프로젝트·씬 키워드 → 일반 프롬프트 맨 앞(프로젝트, 씬 순), 캐릭터 → 그 캐릭터 프롬프트 맨 앞, 그림체 → 마커 자리 = 씬 키워드 뒤(`키워드, 그림체 프롬프트, 일반 프롬프트`). 같은 프롬프트에 이미 있는 키워드는 건너뜀(trim + 소문자 비교)
- **전송**: `buildRunPrompt`가 스냅샷 api의 모든 `Studio87Lora` 노드 `inputs.loras`(링크가 아니면)를 `JSON.stringify([{name, strength}])`로. 87 LoRA 노드가 없는 워크플로는 `WorkflowCheck.hasLoraNode = false` → 로라가 있으면 Params에 노란 경고 "이 워크플로엔 87 LoRA 노드가 없어 로라가 적용되지 않아요"(Generate는 막지 않음; 프로젝트·씬·등장 캐릭터(라이브러리 연결 포함)·Params에서 고른 그림체 로라를 모두 셈). 실행 시 스냅샷 api에 `Studio87Lora`가 없으면(`apiHasLoraNode`) NAI처럼 처리: 마커만 제거, 키워드·로라·`image_loras`·`<lora:…>` 없음 + 경고 로그. 실행 오류 `LoRA not found: x` → "로라 'x'를 ComfyUI에서 찾을 수 없어요"
- **기록**: metadata `loras`, `image_loras` 행, PNG 파일에 iTXt(UTF-8, 압축 없음) `parameters`(A1111 형식: 프롬프트 + 캐릭터 프롬프트, ` <lora:표시이름:강도>`…, `Negative prompt:`, Steps/Sampler/Schedule type/CFG scale/Seed/Size/Workflow) + `87studio`(metadata JSON) — `addPngTextChunks`(실패 시 원본 저장 + 경고 로그). `/metadata` 인스펙터는 `87studio` 청크가 있으면 그 `prompts`(87 문법, 캐릭터 분리·이름)를 프롬프트 출처로 씀(`applyStudio87Prompts` — 표시·프로젝트 생성·Quick 가져오기·그림체로 저장 공통) + 엔진·워크플로·로라 표시, A1111 경로는 `<lora:…>` 제거(`stripA1111LoraTags`). 이미지 상세 "로라" 목록(이름 → /loras, 강도, 출처 배지 프로젝트/씬/캐릭터 이름/그림체 이름, 켠 키워드) + "ComfyUI로 보낸 프롬프트" 접이식. 그림체로 저장(ComfyUI 이미지): 캐릭터 출처를 뺀 로라 체크 목록(기본 체크, 켠 키워드 함께) → 그림체 `loras`. 갤러리 `?lora=<name>`(칩 + ＋ Filter "로라"; 다운로드/내보내기 필터 포함)
- **로라 목록 `/loras`** (사이드바 Library, MasterDetail, `?lora=`): 이름 목록 = ComfyUI 연결 시 `object_info.LoraLoader.lora_name`, 아니면 `<comfy_dir>/models/loras` 재귀 스캔(`.safetensors .ckpt .pt .bin .pth .sft`, 안내 한 줄), 폴더도 없으면 설정 안내. DB 행만 있고 목록에 없으면 "파일 없음"(정보 유지). 처음 보는 파일은 safetensors 헤더만 읽어(8바이트 길이 + JSON, 상한 64MB) 행 생성: `modelspec.trigger_phrase` → 기본 켬, 없으면 `ss_tag_frequency` 상위 20(빈도순, 꺼짐). 상세: 키워드(누르면 기본 켬 토글, 드래그 순서, 추가(`source: 'user'`)·삭제, "파일에서 다시 읽기" = user 키워드 유지), 기본 강도, 메모, 이 로라를 쓴 이미지(핀 = 썸네일 지정, "갤러리에서 보기"). 썸네일 = 지정 이미지 → 헤더 `modelspec.thumbnail` → 같은 폴더 `<base>.preview.png|.png|.jpg|.jpeg|.webp`, 파일 썸네일은 장변 256 webp로 `data/lora-thumbs/<sha1(name)>.webp` 캐시(`/api/lora-thumbs/`)
- 선택자(스모크): 줄 `data-lora-row`, 칩 `data-lora-trigger` + `data-on`, 섹션 `data-lora-section="project|character|scene|style|template"`, ＋ `data-lora-add` / 옵션 `data-lora-option`, 강도 `data-lora-strength(-input)`, 씬 끄기 `data-lora-off`, 목록 `data-lora-item`, 상세 `data-lora-detail`/`data-lora-keyword`+`data-default-on`, 생성 정보 `data-image-lora`/`data-lora-from`, 그림체로 저장 `data-save-lora`, 경고 `data-comfy-no-lora-node`
- 테스트: `src/lib/__tests__/{loras,png-text,lora-meta}.test.ts`, `comfy-run`/`comfy-workflow-check`/`nai-metadata` 케이스, `src/server/services/__tests__/lora-library.test.ts`. 스모크 `scripts/smoke/loras.mjs`(comfy.mjs와 같은 준비: NAI_MOCK 서버 + fake-comfy; 같은 데이터로 재실행 가능)

## 스튜디오 에이전트 (Studio Agent)

- 스펙: `docs/superpowers/specs/2026-12-20-studio-agent-design.md`, 계획 `docs/superpowers/plans/2026-12-20-studio-agent-phase{1,2}.md` (gitignored). 1단계 = 읽기 전용 도구 + 대화 UI, 2단계 = 모드·승인·계획·쓰기 도구·되돌리기·클라이언트 채널·편집 보호
- **LLM**: OpenAI 호환 `/chat/completions`(스트리밍, 도구 호출). SDK 없이 `fetch` + 자체 SSE 파서(`services/agent/llm-client.ts`). 서버 실행(`services/agent/runner.ts`, 세션당 1개 턴, 최대 40라운드), 이벤트는 SSE `GET /api/agent/stream?session=&after=`(`routes/api/agent/stream.ts`; item/session/gone), 클라이언트 `use-agent-stream.ts`(오류 2회면 폴링 폴백)
- **설정** (`settings` 키, 설정 › 에이전트 `agent-settings-card.tsx`): `agent_base_url`, `agent_api_key`(클라이언트에는 마스킹만, `getSetting`/`getAllSettings`도 반환 안 함), `agent_model`, `agent_context_tokens`(기본 128000), `agent_vision`('1'), `agent_expand_reasoning`('0'), `agent_auto_screen`('1'), `agent_extra_instructions`, `agent_default_mode`(새 세션 기본 모드). 연결 확인 = `ping` 도구 호출 지원 여부
- **테이블** (마이그레이션 0027): `agent_sessions`(title, status idle|running|error|interrupted, queued JSON, summary, compacted_through_seq, context_tokens, last_seen_at, last_activity_at, archived_at, **0028** model·effort, **0029** mode) · `agent_items`(session_id CASCADE, seq UNIQUE, kind user|assistant|reasoning|tool|notice|divider, payload JSON, status running|done|error|canceled). `agent_changes`(**0029**: session_id/item_id CASCADE, seq, target_type·target_id·target_label, op, before/after JSON = 바뀐 필드만, undoable, undone_at). 첨부 이미지는 `data/agent-attachments/`(`/api/agent-attachments/`)
- **읽기 도구** (`services/agent/tools/`): get_current_screen, list_projects, get_project, get_scene, get_character, list_library, get_library_character, get_outfit_item, get_bundle, get_style, search_tags, preview_prompts, preview_quick, view_images, query(읽기 전용 SQL, worker + `settings` 테이블 차단 — EXPLAIN rootpage 비교)
- **모델·effort·모드 (입력창 툴바, 스펙 §9)**: 툴바 순서 📎 · 모델 · effort · 모드 · (여백) · 링 · 전송/정지 (`composer-toolbar.tsx`, 창 폭 <480이면 모델 말줄임 + effort 아이콘·약어 + 모드 아이콘만; 모바일 시트도 같은 줄). 세션별 `agent_sessions.model`(NULL = 설정 모델) · `effort`(NULL = 기본 = `reasoning_effort` 안 보냄, low/medium/high). 모델 선택기 = Popover+Command(`listAgentModels` 목록 + 입력값 "‘x’ 사용" + 설정 모델(= NULL)). 세션 전에 고른 값은 draft에 있다가 `sendAgentMessage`의 `model`/`effort`(새 세션·아직 빈 세션만) 또는 업로드로 세션이 생기면 `setAgentSessionOptions`로 적용. 대화 중 실제 모델이 바뀌면 구분선 `model-switch` `{from,to}`("모델: A → B"). 러너는 요청마다 세션 모델·effort를 읽음, 제목·압축 요약은 세션 모델 + effort 없음. 400 본문에 `reasoning_effort`/`reasoning`이 있으면 키 없이 한 번 재시도 + 경고 알림 `effort-unsupported` 1회(서버 메모리 `effortKey(baseUrl, model)`, 이후 그 모델엔 안 보냄). 모드 선택기는 아래 「모드·승인」. 순수 로직 `src/lib/agent/options.ts`(applyEffort, isEffortUnsupported, effortKey, effectiveModel, modelSwitchDivider, sessionOptions; 테스트)
- **쓰기 도구** (`tools/write-*.ts`, 등급 write | delete | cost, 이름 해석은 `write-helpers.ts`; 라이브러리 이름은 전역 라이브러리만, 이름 변경은 `newName`): 프로젝트 update_project·update_project_parameters·set_project_style · 캐릭터 create_character·update_character·delete_character·set_character_position·set_character_presence·update_character_override · 씬 add_scene·rename_scene·move_scenes·delete_scene·update_scene_placeholders·set_scene_axes·set_scene_style · 번들/그림체 create_bundle·update_bundle·delete_bundle·create_style·update_style·delete_style(그림체 `engine` 필수 `nai|comfyui`(update는 선택, 바꾸면 다른 엔진 값 지움), `params`는 그 엔진 키만(NovelAI `sampler`/`scheduler`, ComfyUI `comfySampler`/`comfyScheduler`, 다른 엔진 키는 오류), 로라는 ComfyUI만; get_style이 `engine` 반환) · 라이브러리 create_library_character·update_library_character·create_outfit_item·update_outfit_item·add_fragments·update_fragment·delete_fragment·add_axis_value · 갤러리 set_images·tag_images · Quick quick_update·quick_add_character·quick_update_character·quick_remove_character · 예약 set_reserve_counts. 쓰기마다 `changed` 브로드캐스트 + `agent_changes` 기록, 도구 행에 단어 diff(`[data-agent-diff]`, `src/lib/agent/word-diff.ts`)와 변경 줄(`[data-agent-change]` + ↶ `[data-agent-undo]`)
- **기타 도구** (`tools/read-misc.ts`, `tools/write-misc.ts`, 되돌리기 `undo/misc-adapters.ts`; 핸들러는 server fn과 공유하는 `services/writes/{project-scene-packs,references,tag-bookmarks,tournament}.ts`): 읽기 list_references(projectId 생략 = Quick)·list_bookmarks·get_bookmark·get_tournament(씬 이미지 승패·최근 대결) · 팩(대상 `pack`, 계획 kind `scene`) create_pack·update_pack(newName·position)·delete_pack(delete, 파일은 항상 남김, 이미지가 있으면 되돌릴 수 없음; 이미지 없는 팩은 씬째 재생성) · 씬 reorder_scene(팩 안 순서, 스냅샷 `index`)·set_scene_thumbnail(그 씬 이미지만) · update_project에 description·thumbnailImageId, update_bundle/create_bundle에 description·kind(text↔wildcard)·tags(전체 교체, 소문자)·thumbnailImageId, update_style에 thumbnailImageId, duplicate_style(`이름 (Copy)`) · 참조 이미지(대상 `reference`, kind `reference`) add_reference(갤러리 이미지 → 참조, **cost** — Vibe는 다음 생성 때 인코딩 = Anlas, NAI_MOCK에서는 가짜)·update_reference(strength·informationExtracted·fidelity·referenceMode·enabled)·reorder_references(한 소유자·종류의 id 전부)·delete_reference(파일 삭제 → 되돌릴 수 없음) · 태그 북마크(대상 `bookmark`/`bookmark-image`, kind `bookmark`) create_bookmark·update_bookmark(newName·memo·tags·thumbnailBookmarkImageId)·delete_bookmark(업로드 이미지가 있으면 되돌릴 수 없음, 아니면 태그·갤러리 이미지째 재생성)·add_bookmark_images(이미 있는 이미지는 건너뜀)·remove_bookmark_image(업로드는 되돌릴 수 없음) · 대결(대상 `match`, kind `tournament`) record_match(되돌리기 = 대결 삭제 + 승패 차감) · Quick 장수 `quick_update {count}`(1–100, `quick.update`의 `count`). 실시간 반영: 참조는 쿼리 `['references']`, 태그 갤러리(/tags, 로컬 상태)는 `ClientChannel`이 쏘는 window 이벤트 `87studio:agent-changed`(`AGENT_CHANGED_EVENT`, 훅 `components/agent/use-agent-changed.ts`). 테스트 `services/agent/__tests__/write-misc.test.ts`
- **파츠·로라 도구** (`tools/write-parts.ts`·`write-parts-more.ts`·`write-character-parts.ts`·`slot-parts.ts`·`parts-common.ts`, 순수 인자 해석 `src/lib/agent/parts-args.ts`(테스트), 되돌리기 `undo/parts-adapters.ts`·`parts-more-adapters.ts`, 화면 이름 `services/agent/screen-names.ts`): 라이브러리 delete/duplicate_library_character·delete/duplicate_outfit_item, update_library_character(`loras`·`thumbnailImageId`), update_outfit_item(`coverRules`·`variables`(전체 목록)·`renameVariables` = 조각 토큰·저장된 엔트리 값(슬롯·씬 오버라이드·코디; Quick 로컬 상태 제외) 함께 변경·`thumbnailImageId`), add_fragments/update_fragment `index`(삽입·이동) · 코디 create/update/delete_preset(아이템 엔트리 `{item, vars}`) · 축 create_axis(`owner` = 로컬 축)·update_axis(`newName`·`renameValues`·`values` 전체 순서 = 첫 값 기본·`index`)·delete_axis·delete_axis_value(유일한 값은 거부) · 부위 create/update(`parent`·`index`)/delete_area · 슬롯 파츠 create_character/update_character의 `libraryCharacter`·`outfit`(엔트리, vars를 안 주면 저장된 값 유지)·`axes`(로컬 축만, 같은 이름은 `이름 (소유자)`)·`loras`, 연결 해제 + 빈 의상이면 씬 의상도 비움(기록·되돌리기 포함) · detach_character(분리 = 사본 만들기 + 슬롯·오버라이드 재연결, 전부 기록) · 씬 set_character_scene_parts(`sceneIds`, `outfit` = 엔트리 | `"default"`, `axes`, `reset`)·set_character_presence `sceneIds` · 로라 set_project_loras(`update_project_parameters`는 `loras` 거부)·set_scene_loras(`loras`/`add`/`remove`/`projectOff`/`projectOn`)·update_lora(계획 kind `lora`, 키워드 전체 또는 add/remove/on/off, 기본 강도, 메모; 대상 id = 로라 이름) · Quick quick_update `loras`, quick_add_character(`position`·`outfit`·`axes`·`loras`), quick_update_character(`outfit`·`axes`·`loras`), quick_duplicate_character·quick_move_character. 로라 이름은 설치 목록(`getLoraNameList`)으로 확인(목록을 모르면 통과), 키워드는 그 로라의 것만. 이름 해석은 전역 + 화면 프로젝트의 프로젝트 전용 사본. 대상 타입 `outfit-preset`·`axis`·`area`·`lora`. 되돌리기: 삭제된 라이브러리 캐릭터·아이템은 로컬 축·값·조각(조건 id 재매핑)과 함께 재생성되고 슬롯 연결·의상 엔트리(슬롯·오버라이드·코디)·로컬 축 값이 새 id로, 코디·축·부위·축 값(원래 자리)도 재생성. 복제본은 만든 뒤 조각이 늘면 `skip-in-use`(`#fragments`). 이미지가 연결된 캐릭터·아이템·코디, 조건·가림 규칙·씬/이미지 기록이 쓰는 축·값, 쓰는 부위 삭제는 되돌릴 수 없음 카드. 읽기: list_library `areas`(트리)·프로젝트 전용 표시·변수·코디 엔트리·축 값 `이름#id`·로컬 축 `label`, get_preset, list_loras(`query`), 축 값 이름은 `이름 (소유자)`로 구분. 화면 보고에 선택 캐릭터(`characterId`/`characterName`, Quick `quickCharacterIndex`), 라이브러리 `libraryCharacterId`/`outfitItemId`/`presetId`, `names` 맵(id → 이름), Quick 요약에 위치·로라·장수. 로라 상세(`/loras`)는 편집하지 않은 항목만 바깥 변경을 따름
- **모드·승인** (스펙 §4.5·§5, 순수 `src/lib/agent/modes.ts`): 세션별 `agent_sessions.mode` — plan(읽기 + `propose_plan`만) · confirm-all(모든 쓰기 질문) · confirm-risky(기본, delete/cost만) · auto(묻지 않음, 툴바 버튼 amber). **되돌릴 수 없는 변경은 auto에서도 항상 카드**(이미지가 있는 씬 삭제, 다른 곳에서 쓰는 번들·그림체 삭제 — 카드에 `[data-agent-irreversible]` 이유 줄, 실행 후 Undo 없음). 툴바 모드 선택기(`[data-agent-mode]`), `/mode <m>`, Ctrl/Cmd+Shift+M 순환, 바꾸면 구분선 `mode-switch`. 승인 카드(`[data-agent-approvals]`, 한 단계의 여러 호출 = 카드 하나, 뒤 호출은 `waiting`; 새로고침해도 유지) 승인/거절, 카드가 떠 있을 때 메시지를 보내면 거절 + 그 글이 이유(`Rejected by the user.\nReason: …`; 이미 대기열에 있던 메시지가 먼저 — 진행 중 보낸 대기 메시지도 그 턴이 카드에서 멈추면 이유가 됨). **승인 시 다시 미리보기**: 그 사이 데이터가 바뀌어(되돌릴 수 없게 됨, 대상·요약·diff가 다름) 카드와 다르면 적용하지 않고 새 미리보기로 카드를 다시 띄움(`approval.refreshed`, 노란 줄 `[data-agent-refreshed]`, 순수 `previewChanged`). 카드: 되돌릴 수 없음 줄은 한 번, 삭제는 취소선 diff 없이 대상만. 카드에서 멈춘 턴의 푸터 = "확인을 기다리는 중"(`[data-agent-turn-footer="waiting"]`)
- **계획** (`tools/plan-tool.ts`): plan 모드에서 `propose_plan {summary, steps:[{kind, target, …}]}` → 계획 카드(`[data-agent-plan-card]`, 단계 `[data-agent-plan-step=<kind>]`). 승인하면 계획의 kind(project·character·scene·bundle·style·library·gallery·quick·reserve)에 속한 쓰기 도구만 열리고 confirm-risky 규칙으로 실행, 다른 kind 호출은 "Not in the approved plan" 거부. 실행 중인 계획은 마지막 사용자 메시지 뒤의 것만 인정(새 메시지·재시작 복구 시 `partial`로 끝남)
- **되돌리기** (순수 `src/lib/agent/undo.ts`, 서버 `services/agent/undo/` 어댑터): 변경 줄 ↶(그 변경만) 또는 `/undo` → 대화상자 "Undo all"(세션의 되돌리지 않은 변경을 역순). 대상이 에이전트가 남긴 그대로일 때만(기록된 필드만 비교) 복원/삭제/재생성, 그 뒤 사람이 고친 것은 `skip-changed`(덮어쓰지 않음), 사용 중이면 `skip-in-use`(에이전트가 만든 씬: 이미지, 만든 뒤 생긴 플레이스홀더·축, 생성 시 기록 `#overrides`와 다른 캐릭터별 값 — `#` 키는 비교 제외). 삭제 되돌리기(재생성)는 없어진 라이브러리 캐릭터·의상·축 값·그림체 참조를 빼고, 실패하면 만든 행을 다시 지움(반쪽 행·재시도 중복 없음). 재생성되면 그 대상을 가리키는 다른 변경 기록(오버라이드 `<씬>:<캐릭터>`, 예약 장수 대상·counts 키, 스냅샷 속 그림체 id, 라이브러리 캐릭터/의상의 링크·의상 목록·조각 주인·고유 축 주인, 축/값 id가 든 조건·축 값, 북마크 이미지의 북마크)도 새 id로(`repointRow`, `DEPENDENT_TARGETS`; 라이브러리 캐릭터/의상 재생성은 조각·고유 축·값도, 축 재생성은 값도 따로 re-point, 앱 탭이 있으면 Quick Generate 캐릭터도 다시 연결 `undo/quick-refs.ts`). 에이전트가 만든·복제한 라이브러리 캐릭터/의상은 생성 시 `#digest`(조각 글·조건·부위 순서 + 고유 축·값, 위치 기준)와 다르면 `skip-in-use`. 만들기 기록(`create_pack`·`create_axis`·`create_area`·씬)에는 위치(`index`)를 넣지 않음. 캐릭터 되돌리기는 씬 의상을 지우지 않음(`keepOverrideOutfits`). 축/값 삭제는 Quick Generate가 고른 값이면(또는 확인할 앱 탭이 없으면) 되돌릴 수 없음. 호출마다 등급이 다를 수 있음(`WritePreview.grade`, 예: 바이브 재인코딩이 필요한 `update_reference` = cost). 썸네일 인자는 그 대상에 연결된 이미지만(`image_styles`/`image_bundles`/`image_library_links`). 결과는 알림 `undo`(`payload.undo`) + 토스트 "Undid n · skipped m", 다음 요청에 "[Note] The user undid …"
- **클라이언트 채널** (`services/agent/client-channel.ts`, `components/agent/client-channel.tsx`, 순수 `src/lib/agent/client-actions.ts`): 탭마다 SSE `/api/agent/client?tab=`. `changed` = 에이전트가 바꾼 대상 → 라우터/쿼리 무효화(`invalidationFor`). `action` = Quick Generate·예약 장수(탭의 localStorage)를 가장 최근 화면을 보고한 탭이 리듀서로 적용 → `87studio:local-state` 이벤트(다른 탭은 `storage`) → before/after 회신(10초). 연결된 탭이 없으면 ToolError `no-tab`("No open app tab …"). 액션은 그 탭의 가장 새 연결 하나에만, 탭은 적용 전에 `claimClientAction`(그 탭·아직 대기 중일 때만 true — 서버에서 시간이 지난 요청은 적용 안 함) 후 적용·회신(`completeClientAction`은 그 탭 id만). 복제된 브라우저 탭(같은 sessionStorage 탭 id, 다른 `page` id)은 `duplicate` 이벤트를 받고 새 탭 id로 다시 연결
- **편집 보호** (순수 `src/lib/agent/sync-draft.ts` `syncDraft/syncFields/mergeChangedKeys`, UI `components/common/external-change-bar.tsx`): 열린 화면은 바뀐 값을 따라감. 사람이 입력 중(포커스/입력함)인 필드는 입력값 유지 + "에이전트가 바꿨어요 [불러오기] [내 것 유지]" 바(`[data-external-change]`), 저장은 바뀐 키만 최신 서버 값 위에, 기준값은 저장이 성공한 뒤에만 이동(실패하면 계속 바뀐 상태), 저장 전에 시작된 새로고침이 옛 값을 보여도 바깥 변경으로 보지 않음(`dropStaleEchoes`). **바는 에이전트 변경일 때만**: `ClientChannel`이 `changed` 브로드캐스트(에이전트 쓰기·에이전트 창의 되돌리기)의 대상을 `src/lib/agent/agent-change-log.ts`에 기록하고(`recordAgentChange`), 편집기는 자기 대상(`agentMatch`: 그림체 `style:id`, 번들 `bundle:id`, 워크스페이스 `project:id`, 캐릭터 `character:id`, 플레이스홀더 `scene:id`/`override:씬:캐릭터`)에 그 필드를 맞춘 뒤(기준 = 2초 이상 지난 변경까지, 15초 지난 변경은 무시) 새 에이전트 변경이 있을 때만 바/채택. 그 외 서버 값 변화(자기 저장의 늦은 응답·옛 새로고침)는 수정 중인 필드면 입력값을 조용히 유지(`syncDraft`의 `outside: false`), 깨끗한 필드는 그대로 채택. 그림체 상세는 낙관적 캐시를 항상 최신 미저장 값으로 쓰고(취소 전·후 두 번), 저장 후엔 그사이 다시 고친 필드를 옛 값으로 덮지 않음 + `noteSaved`. 워크스페이스 파라미터는 여기서 바꾼 키만 기억해 최신 서버 파라미터 위에 씀(`changedKeys`/`mergeKeys`). 적용: 워크스페이스 프롬프트(`[data-sync-field]`)·캐릭터·씬 플레이스홀더·번들·그림체·Quick Generate. 프롬프트 에디터는 포커스 중에도 자기가 내보낸 값이 아닌 외부 값은 반영(선택 범위 clamp). Quick Generate 저장은 이 탭이 바꾼 필드만, 지금 저장된 값 위에, 바꾼 게 없으면 쓰지 않음(다른 탭의 늦은 localStorage 사본이 새 값을 덮지 않게)
- **떠 있는 창과 메뉴**: 에이전트 창·Tag Search 창은 `z-50`(Radix 팝오버/메뉴와 같은 층) — 나중에 열린 포털(메뉴·툴팁)이 DOM 순서로 위에 그려짐. 제목줄 드래그는 실제 제목줄 DOM 안의 포인터만(포털된 제목줄 메뉴의 클릭을 가로채지 않게)
- **압축**: 컨텍스트 ≥80%면 다음 전송 전 자동, `/compact [지시]` 수동 → 구분선(✂). 최근 사용자 2턴 보존. 링: <70% 흐림, 70–90% 경고, >90% 위험
- **UI**: 전역 플로팅 창(Ctrl/Cmd+Shift+L, 사이드바 하단 버튼 + 세션 점; 최소 420×360, 기본 760×680, 폭 ≥720이면 세션 목록 옆에; 다른 모달이 열려 있으면 그 안으로 포털), 모바일은 하단 시트. 타임라인은 Paseo 패턴: 한 행 컴포넌트(`agent-row.tsx`, 12px 아이콘·요약·↗·⚠, 상세는 최대 400px 자체 스크롤) + 한 상세 렌더러(`agent-details.tsx`), 표시 모드 full / tools(연속 도구 묶음, 기본) / turns, 턴 푸터(진행 중 시간 / "Worked for" + 복사). 입력: Enter 전송, 슬래시 `/compact /new /rename /clear /mode /undo`, 📎(현재 화면 칩·갤러리·업로드, 최대 8장), 진행 중 전송 = 대기열(편집·지금 보내기·취소), Stop. 오류 알림 + 다시 시도
- **안전·순서 규칙**: agent server fn은 모든 id를 양의 정수로 검사(`src/lib/agent/validate.ts`, 첨부 업로드 경로는 `data/agent-attachments/<n>/<uuid>.png`만), 세션 삭제는 첨부 폴더가 루트 안인지 확인 + 대기열을 버리고 진행 중 턴/압축만 멈춘 뒤 바로 삭제(`deleteAgentSessionNow`). 수동 `/compact`는 턴처럼 실행(세션 running, 그동안 보낸 메시지는 대기열, Stop으로 중단), compacted_through_seq는 뒤로 가지 않음. Retry는 마지막 오류 알림에만, 더 새 사용자 메시지가 있으면 서버가 거부(`src/lib/agent/retry.ts`). 모델로 보내는 기록(`history.ts`): 요약은 system 메시지에, 연속 user 메시지는 합침, 깨진 도구 인자는 `{}`, 기록이 assistant로 끝나지 않음, 같은 이미지는 가장 최근 위치에서만 그림으로. 연결 확인에서 다른 주소 + 키 미입력이면 저장된 키를 보내지 않음. SQL worker에도 `prompt_has_tag` 등록(`src/lib/agent/prompt-tag-src.ts`, TS 버전과 같은지 테스트). 스트림은 SSE 2회 실패 시 폴링(진행 중 400ms / 대기 3s) + 10초마다 SSE 재시도
- localStorage: `87studio-agent-window`({rect, open, minimized}), `87studio-agent-session`, `87studio-agent-display`, `87studio-agent-list`
- 순수 로직 `src/lib/agent/`(history, context, timeline, row-display, sent-images, session-dot, slash, screen, format; 테스트 `__tests__/`), 서버 `src/server/services/agent/`, server fn `src/server/functions/agent.ts`
- **스모크** (실제 LLM 없이):
  ```bash
  node scripts/demo/seed.mjs --out demo-mock
  NAI_MOCK=1 STUDIO_DATA_DIR=$PWD/demo-mock/data node node_modules/vite/bin/vite.js dev --port 3100 --strictPort
  node scripts/smoke/fake-llm.mjs --port 8299
  PW_CORE=<playwright-core> node scripts/smoke/agent.mjs http://127.0.0.1:3100 demo-mock/data/studio.db
  ```
  fake-llm 로그·dev 로그는 레포 밖에. 같은 데이터로 재실행 가능(매번 새 세션). fake-llm: `/models` = fake-model·fake-model-pro, `POST /__control {rejectEffort:true}`면 `reasoning_effort`가 든 요청에 400. 스모크는 창 안 메뉴·팝오버·툴팁이 창 위에 그려지는지 hit-test(`paintedOnTop`). `SMOKE_ONLY=write`(설정 + 2단계 구간만) / `mobile`. 2단계 구간: fake-llm 시나리오 `w-prompt w-delete w-two w-plan w-bad-kind w-style w-quick w-reserve`(도구 인자는 `POST /__control {vars}`), 시작 시 라이브러리 "Rina" + 의상 "Blazer"(Front 조각 2개)를 멱등 삽입 — 모드 선택기·단축키, 쓰기 + diff + ↶, 삭제 카드(되돌릴 수 없음·메시지로 거절·auto에서도 카드), 한 단계 두 호출 카드·새로고침 유지, 계획 → 조각 추가 → /undo, 계획 밖 거부, 그림체 3카드, Quick(두 탭·중복/덮어쓰기 없음)·예약 장수, 한글 입력·undo/redo 회귀, 입력 중 보호 바, 사람이 고친 뒤 /undo skip, 탭 없음 no-tab, 390 카드·모드 선택기

## NAI Mock 모드 (유료 API 없이 큐 테스트)

- 환경변수 `NAI_MOCK=1`을 **서버 시작 시** 지정한 경우에만 활성. **`STUDIO_DATA_DIR` 없이는 시작을 거부**(가짜 이미지/Vibe가 실제 `./data`에 쌓이지 않도록, 에러 출력 후 exit 1) (미설정이면 동작 변화 없음). 시작 시 경고 로그/콘솔 출력, 사이드바에 `MOCK` 배지(`data-testid="mock-badge"`, `getAppInfo` server fn의 `naiMock`)
- `src/server/services/nai-mock.ts`: novelai.net으로 **어떤 네트워크 요청도 보내지 않음** (이미지 생성 + Vibe 인코딩 모두). `NAI_MOCK_DELAY_MS`(기본 1500) 후 sharp로 만든 그라디언트 + "MOCK seed {seed}" PNG를 ZIP에 담아 실제 응답과 같은 형태로 반환
- API 키 없이도 동작 (생성 시 키 검사 생략, `getSetting('nai_api_key')`는 mock일 때 `'mock'` 반환, 키 검증은 항상 valid)
- 실패 주입: 프롬프트(일반/네거티브/캐릭터)에 `__mock_fail__` → 매번 실패(`NAI API error 500 ... Mock failure`), `__mock_fail_once__` → 같은 프롬프트의 첫 호출만 실패(재시도 테스트용)
- 큐 UI 보강: 큐가 에러로 멈추면 큐 페이지 상단에 에러 배너(`data-queue-error`: 오류 메시지 + Retry/Skip). 마지막 남은 작업이 실패해도 진행 위젯/사이드바 위젯이 에러 상태로 계속 표시됨
- 실행: `scripts/demo/start-demo.bat`은 `NAI_MOCK=1`, `NAI_MOCK_DELAY_MS=1500`, `STUDIO_DATA_DIR=demo/data`로 :3001 실행. 개발 서버 테스트(실제 `./data`와 분리):
  ```bash
  runtime/node/node.exe scripts/demo/seed.mjs --out demo-mock        # /demo-mock/ 은 .gitignore
  NAI_MOCK=1 NAI_MOCK_DELAY_MS=1500 STUDIO_DATA_DIR=$PWD/demo-mock/data     runtime/node/node.exe node_modules/vite/bin/vite.js dev --port 3100 --strictPort
  PW_CORE=<playwright-core> runtime/node/node.exe scripts/smoke/queue.mjs http://127.0.0.1:3100 demo-mock/data/studio.db
  ```
- `scripts/smoke/queue.mjs`는 MOCK 배지가 없거나 큐가 idle이 아니면 **실행을 거부**(exit 2). 큐 상태(일시정지/에러)는 서버 메모리에 남으므로 중단된 실행 뒤에는 서버를 재시작하고 다시 seed

## 주요 사용 플로우

### 프로젝트 기반 (정석)

1. 설정 페이지에서 NAI API 키 입력
2. (선택) 프롬프트 번들 생성 → 자주 쓰는 프롬프트 스니펫 등록, 그림체 생성 → Params에서 선택
3. 씬 팩 생성 → 씬(포즈/제스처) 추가 (또는 SD Studio JSON 임포트)
4. 프로젝트 생성 → 캐릭터 슬롯 추가 → 프롬프트 템플릿 작성 (CodeMirror, 단부루 자동완성)
   - 또는 메타데이터 인스펙터에서 기존 NAI 이미지로부터 프로젝트 생성
5. (선택) 참조 이미지 등록 (Vibe Transfer / Precise Control)
6. 프로젝트에 씬 팩 할당 (스냅샷) → 캐릭터별 오버라이드 편집
7. 씬 선택 (다중 가능) → 배치 생성 (비동기)
8. 갤러리에서 결과 확인 → 즐겨찾기/별점/태그 선별
9. 이상형 월드컵으로 이미지 랭킹 → 최종 이미지 세트 완성
10. 갤러리에서 필터/선택 기반 일괄 다운로드

### 빠른 생성

1. /generate에서 프롬프트 직접 입력 → 참조 이미지 설정 → 즉시 생성

### 선택 데이터 (Settings › Data)

- **아무것도 자동으로 받지 않는다.** `start.ps1`/`start.sh`는 Node·의존성·마이그레이션·빌드·실행만 한다(Danbooru DB 단계 없음). 데이터가 없어도 프롬프트 작성·생성·갤러리는 모두 동작. 이미 `data/danbooru.db`(+`.version`)나 `naia-ko-v*.db`가 있는 기존 사용자는 설치됨으로 표시됨
- 데이터셋 4개: `danbooru`(`danbooru.db` ~277MB, 태그 자동완성·설명 기본), `ko`(한국어 태그 데이터 `naia-ko-v1.db` ~15MB, `requires danbooru`), `semantic`(자연어 검색 인덱스 `tag-index-*.bin/.json` + EmbeddingGemma 모델, `requires danbooru`; 모델은 해시 없이 `src/lib/semantic.ts`의 모델 id/dtype으로 식별), `bgRemove`(배경 제거 모델 `isnetis.onnx` ~176MB, 독립 설치 가능 — `danbooru` 불필요)
- **매니페스트** `data-manifest.json` (HF 베이스 URL 옆): `{ schema: 1, files: { "<key>": { version, files: [{ name, size, sha256 }], requires?: [...] } } }`. 앱 내장 사본 `BUILTIN_MANIFEST`(`src/lib/data-manifest.ts`)가 폴백(원격 키가 없으면 내장 항목 유지). 서버 시작당 1회 + 「업데이트 확인」 버튼으로 원격 확인, 실패하면 조용히 내장 사용. 업데이트는 사용자가 누를 때만 적용, 있으면 설정 사이드바 항목에 점
- **환경변수** `DATA_BASE_URL`(끝 `/`)로 다운로드 베이스 덮어쓰기(테스트용 로컬 서버). **NAI_MOCK에서는 `DATA_BASE_URL`이 없으면 네트워크 접근 안 함**(매니페스트 포함). 자연어 인덱스는 `SEMANTIC_INDEX_URL`이 있으면 그쪽
- 서버: `services/data-registry.ts`(경로·설치 버전·매니페스트 상태; danbooru 버전 = `data/danbooru.db.version`, 나머지 = `data/data-versions.json`/파일명), `services/data-files.ts`(스트리밍 다운로드 → `<file>.tmp` → size+sha256 검증 → 핸들 닫고(`closeDanbooruDb`/`closeKoDb`, 캐시 초기화, WAL/SHM 제거) 원자적 rename → 재오픈. 검증 실패/취소면 기존 파일 유지 + 오류 상태, 데이터셋당 동시 1개, 상태는 서버 메모리라 새로고침 후에도 유지), server fn `functions/data.ts`(`getDataFilesStatus`, `checkDataUpdates`, `installDataset`, `cancelDatasetInstall`, `deleteDatasetFiles`). `semantic`은 기존 `services/semantic.ts`(`enable`/`reinstallIndex`/`deleteFiles`)에 위임
- UI: 설정 › 데이터(`components/data/data-settings-card.tsx`; 행 = 이름·용도·크기·설치 버전·상태(설치 안 됨/받는 중 n%/설치됨(최신)/업데이트 있음/오류)·받기/업데이트/다시 받기/삭제). Danbooru DB가 없으면 한국어·자연어 행은 「Danbooru 태그 DB가 먼저 필요해요」+ 비활성. Danbooru 삭제는 확인 다이얼로그(자동완성·한국어·자연어 중단 경고). 안내(전부 닫을 수 있고 막지 않음): 대시보드 한 줄(`data-hint-line.tsx`, localStorage `87studio-data-hint-dismissed`), Tag Search 창·/tags 검색의 `NeedsTagData` 패널, 에디터 헤더 태그 정보 토글(DB 없으면 토스트 + 열기), ko 로캘 Tag Search의 한국어 데이터 한 줄. 훅 `use-data-files.ts`(`useDataStatus` 폴링, 설치 상태가 바뀌면 `tag-db-installed`/`tag-search` 등 의존 쿼리 무효화)
- 순수 로직 `src/lib/data-manifest.ts`(`parseManifest`, `mergeManifest`, `compareVersions`, `deriveState`, `missingRequirements`, `formatBytes`; 테스트 있음)
- **새 데이터 버전 배포**: HF 데이터셋에 파일 업로드(새 버전은 같은 이름 덮어쓰기 가능, 한국어는 `naia-ko-v<N>.db` 새 이름 권장) → `node scripts/build-data-manifest.mjs --dir <파일 폴더> --prev data-manifest.json --version <key>=<새 버전> --out data-manifest.json`(sha256·크기 자동 계산) → `hf upload snuff8729/87-studio data-manifest.json data-manifest.json --repo-type dataset`. 앱 코드는 파일 이름이 바뀌는 경우에만 건드리면 되고(`BUILTIN_MANIFEST`는 오프라인 폴백이라 가끔 갱신), 기존 사용자는 설정 › 데이터에서 「업데이트 있음」을 보고 직접 업데이트
- 스모크: `scripts/smoke/data.mjs`(NAI_MOCK 서버 + `DATA_BASE_URL` 로컬 픽스처 서버, danbooru.db 없는 throwaway 데이터: 안내·설치·진행률·업데이트·재다운로드·체크섬 실패·삭제)

## 배포 / 실행

- **간편 실행**: `start.sh` (Linux/macOS) / `start.bat` (Windows)
  - Node.js v22.12.0 자동 다운로드 (`./runtime/node/`), 의존성 설치, DB 마이그레이션, 빌드, 서버 실행 (브라우저는 자동으로 열지 않음, http://localhost:3000)
  - Node.js가 설치되지 않은 환경에서도 사용 가능
  - 태그 데이터는 시작 시 받지 않음 — 설정 › 데이터에서 직접 받는다
- **업데이트**: `update.bat` / `update.sh` — 최신 버전 태그로 체크아웃(detached) 후 의존성·마이그레이션·빌드. git clone으로 받은 폴더에서만 동작(ZIP은 안내 후 중단). 시작 시 포트 3000이 열려 있으면(서버 실행 중) 중단, 브랜치 위에 있으면 태그로 전환된다는 경고 + y/N 확인(기본 No), `src/routeTree.gen.ts`·`package-lock.json`만 수정된 경우 자동 복원하고 그 외 추적 파일 수정이 있으면 목록 표시 후 중단(stash/reset 없음). `UPDATE_DRY_RUN=1`이면 체크아웃 직후 종료(테스트용)

## 개발 명령어

```bash
pnpm install                    # 의존성 설치 (npm install도 가능: package-lock.json과 pnpm-lock.yaml은 같은 버전을 고정 — 갱신은 설치된 트리 기준으로 npm lock 생성 후 `pnpm import`)
pnpm dev                        # 개발 서버 실행 (포트 3000)
pnpm build                      # 프로덕션 빌드
pnpm start                      # 프로덕션 서버 실행
pnpm test                       # 테스트 실행 (vitest)
pnpm lint                       # ESLint
pnpm format                     # Prettier
pnpm check                      # Prettier + ESLint 자동 수정
pnpm db:generate                # 마이그레이션 생성
pnpm db:migrate                 # 마이그레이션 적용
pnpm db:studio                  # Drizzle Studio (DB 브라우저)
```

## 테스트

### 구성

- **Vitest** v3 — 테스트 프레임워크 (`vitest.config.ts`에서 별도 설정)
- **환경**: Node (서버 유틸리티 대상, 브라우저 API 불필요)
- **경로 별칭**: `@/*` → `./src/*` (vite-tsconfig-paths 플러그인)
- **실행**: `pnpm test` (one-shot), `pnpm test -- --watch` (워치 모드)

### 테스트 파일 구조

테스트 파일은 대상 모듈과 같은 디렉토리의 `__tests__/` 하위에 배치 (약 90여 개 단위 테스트):

```
src/
├── components/
│   ├── editor-shell/__tests__/      # history-columns, use-editor-persist, use-generate-shortcut
│   ├── layout/__tests__/            # nav-items (활성 항목, 에디터 라우트, 자동 접힘)
│   └── workspace/__tests__/         # pending-saves, placeholder-save-plan, reserve-*, scene-* (add/board/filters/palette/rail/selection)
├── lib/
│   ├── __tests__/                   # placeholder, bundle, wildcard, character-parts, hair, preset-match, character-positions,
│   │                                # characters, scene-characters, scene-templates, project-packs, quick-parts,
│   │                                # style-bundles, styles, save-as-bundle, loras, lora-meta, png-text,
│   │                                # comfy-* (fingerprint/issue-text/refs/run/samplers/sync/workflow-check),
│   │                                # nai-* (import/metadata/models/to-sd), sd-to-nai, prompt-emphasis, sd-studio-import,
│   │                                # outline, postprocess, data-manifest, tag-* / ko-tags / semantic / dtext / gallery-filters / win-rate 등
│   └── agent/__tests__/             # 에이전트 순수 로직 (modes, options, history, undo, sync-draft, client-actions, parts-args, timeline, slash, word-diff 등)
└── server/
    ├── __tests__/                   # data-dir
    └── services/
        ├── __tests__/               # download, image-query, lora-library, comfy-{http,snapshot,workflows}, nai-{account,characters,mock,request}
        └── agent/__tests__/         # client-channel, registry, runner, schema-summary, sql-runner, undo, write-* (harness/project-scenes/bundles-styles-gallery/parts/parts-more/misc)
```

### 테스트 작성 규칙

- `import { describe, it, expect } from 'vitest'` 명시적 임포트
- 순수 로직은 `src/lib/`에 분리해 DB 없이 테스트하고, 에이전트 쓰기/되돌리기 테스트는 `write-harness.ts`로 격리된 SQLite DB에서 검증
- `nai-metadata.test.ts`에서 PNG 바이너리를 직접 생성하여 tEXt 청크 파싱 테스트 (Stealth Alpha는 브라우저 API 의존으로 제외)
