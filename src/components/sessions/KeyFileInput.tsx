import { open } from "@tauri-apps/plugin-dialog";

interface Props {
  value: string;
  onChange: (path: string) => void;
}

/** 개인키 파일 경로 입력 + 파일 선택 버튼. */
export function KeyFileInput({ value, onChange }: Props) {
  async function pick() {
    const path = await open({
      title: "개인키 파일 선택",
      filters: [
        { name: "개인키", extensions: ["pem", "key", "ppk"] },
        { name: "모든 파일", extensions: ["*"] },
      ],
    });
    if (typeof path === "string") onChange(path);
  }

  return (
    <div className="field">
      개인키 파일
      <div className="file-picker">
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="C:\keys\server.pem" title={value} />
        <button type="button" onClick={pick}>
          찾기
        </button>
      </div>
    </div>
  );
}
