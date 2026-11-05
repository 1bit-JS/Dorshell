import React, { useSyncExternalStore } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { PopoutApp } from "./PopoutApp";
import { language, onLanguage } from "./lib/i18n";
import { popoutSpec } from "./lib/popout";

// 앱 밖으로 띄운 터미널 창은 같은 페이지를 `?popout=...` 주소로 연다.
const popout = popoutSpec(window.location.search);

/** 언어를 바꾸면 화면 전체를 다시 그린다. 상태는 그대로라 접속도 끊기지 않는다. */
function Root() {
  useSyncExternalStore(onLanguage, language);
  return popout ? <PopoutApp spec={popout} /> : <App />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
