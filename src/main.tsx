import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { PopoutApp } from "./PopoutApp";
import { popoutSpec } from "./lib/popout";

// 앱 밖으로 띄운 터미널 창은 같은 페이지를 `?popout=...` 주소로 연다.
const popout = popoutSpec(window.location.search);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{popout ? <PopoutApp spec={popout} /> : <App />}</React.StrictMode>,
);
