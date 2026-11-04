fn main() {
    // 아이콘은 실행 파일에 들어가므로, 바뀌면 다시 빌드한다.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
