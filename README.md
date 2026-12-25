# Ảnh Nét

Xóa watermark và phóng to ảnh hàng loạt trên Windows và Linux. Ảnh được xử lý ngay trên máy, không cần mạng.

## Tải về

Bản mới nhất: [trang Releases](https://github.com/nhatc15/anh-net/releases/latest). Repo đang private nên cần đăng nhập GitHub bằng tài khoản có quyền xem.

| Hệ điều hành | Bản 1.0.0 | Dung lượng |
| --- | --- | --- |
| Windows (nên dùng) | [Bộ cài .exe](https://github.com/nhatc15/anh-net/releases/download/v1.0.0/AnhNet-1.0.0-win-x64.exe) | 422 MB |
| Windows, không cần cài | [File .zip](https://github.com/nhatc15/anh-net/releases/download/v1.0.0/AnhNet-1.0.0-win-x64.zip) | 764 MB |
| Ubuntu, Debian (nên dùng) | [Gói .deb](https://github.com/nhatc15/anh-net/releases/download/v1.0.0/AnhNet-1.0.0-linux-amd64.deb) | 468 MB |
| Linux khác | [AppImage](https://github.com/nhatc15/anh-net/releases/download/v1.0.0/AnhNet-1.0.0-linux-x86_64.AppImage) | 473 MB |

- **Windows:** app chưa có chữ ký số. Nếu SmartScreen cảnh báo, bấm **More info → Run anyway**.
- **Ubuntu, Debian:** cài bằng `sudo apt install ./AnhNet-1.0.0-linux-amd64.deb`.
- **AppImage:** cấp quyền chạy bằng `chmod +x`. Nếu báo lỗi FUSE, chạy với `--appimage-extract-and-run`.

## Cách dùng

1. Kéo thả ảnh hoặc thư mục vào cửa sổ.
2. Bấm **Đánh dấu vùng cần xóa**, kéo khung hoặc tô cọ phủ kín watermark.
3. Bấm **Áp dụng cho tất cả ảnh** nếu watermark nằm cùng chỗ trên cả loạt.
4. Chọn 2× hoặc 4×, rồi bấm **Bắt đầu**. Bấm vào ảnh đã xong để so sánh trước và sau.

Kết quả nằm trong thư mục `Da-xu-ly` cạnh ảnh gốc, hoặc thư mục bạn chọn. Ảnh gốc không bị thay đổi.

Chỉ dùng tính năng xóa watermark với ảnh của bạn hoặc ảnh bạn được phép chỉnh sửa.

## Chạy từ mã nguồn

Cần Node.js 22 trở lên.

```bash
npm install
npm run setup     # tải model AI, khoảng 300 MB, có kiểm tra SHA-256
npm start
npm test
```

## Đóng gói

```bash
npm run linux     # .deb và AppImage
npm run win       # bộ cài và ZIP
```

Kết quả nằm trong `dist/`. Nếu AppImage báo lỗi FUSE, dùng `.deb` hoặc chạy với `--appimage-extract-and-run`.
Khi đóng gói bản Windows trên Linux, cần có Wine và gói `@img/sharp-win32-x64`
(cùng phiên bản với `sharp`) trong `node_modules/@img`. Mỗi bản nên đóng gói riêng trên đúng hệ điều hành nếu có thể.

## Cấu trúc

| File | Vai trò |
| --- | --- |
| `src/core.cjs` | Xóa watermark, phóng to, đọc và ghi ảnh |
| `src/engine.cjs` | Tiến trình riêng chạy `core.cjs` |
| `src/main.cjs` | Cửa sổ, hộp thoại, quản lý tiến trình, chọn CPU hoặc GPU |
| `src/ui/` | Giao diện |
| `build/setup.cjs` | Tải model và runtime Node cho Linux |

Trên Linux, `engine.cjs` chạy bằng bản Node riêng trong `runtime/` vì sharp bị sập khi chạy trong Electron.

## Model

| Model | Nguồn gốc | Giấy phép |
| --- | --- | --- |
| LaMa | [advimman/lama](https://github.com/advimman/lama), bản ONNX của [Carve](https://huggingface.co/Carve/LaMa-ONNX) | Apache-2.0 |
| Real-ESRGAN | [xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) | BSD-3-Clause |

## Phát hành

Tăng `version` trong `package.json`, sửa link ở mục Tải về, commit, rồi đẩy tag:

```bash
git tag -a v1.0.1 -m "1.0.1" && git push origin v1.0.1
```

GitHub Actions sẽ test, đóng gói, mở thử app trên Windows và Linux, rồi đưa file cài đặt lên trang Releases.
