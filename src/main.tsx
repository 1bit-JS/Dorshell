import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { PopoutApp, popoutTarget } from "./PopoutApp";

// 앱 밖으로 띄운 터미널 창은 같은 페이지를 `?popout=...` 주소로 연다.
const popout = popoutTarget(window.location.search);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{popout ? <PopoutApp target={popout} /> : <App />}</React.StrictMode>,
);
