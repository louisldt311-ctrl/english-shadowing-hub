# 🎧 English Shadowing Hub v2 (Gemini AI + YouTube)

Ứng dụng web luyện **Shadowing + Active Recall + Mindmap + Từ vựng** chạy 100% trên **GitHub Pages** — dùng ngon trên cả **điện thoại (4G ngoài đường)** lẫn **máy tính**.

## ✨ Mới trong bản v2
- **Tự động lấy Transcript + Mindmap + Từ vựng IPA bằng Gemini API**: dán bất kỳ link YouTube công khai nào (kể cả video **không có sẵn CC**) → bấm 1 nút là Gemini xem/nghe trực tiếp video và trả về:
  - Transcript có mốc thời gian (`click-to-seek`)
  - 3–4 thẻ **Mindmap Outline** (tiếng Việt + keyword tiếng Anh)
  - 8–12 **từ vựng / collocations** kèm IPA, nghĩa tiếng Việt & câu ngữ cảnh
  - Hỗ trợ **cắt đoạn theo phút** (`Từ phút` → `Đến phút`) cho podcast dài!
- **Bảo mật API Key**: key Gemini của bạn **chỉ lưu trong `localStorage` của trình duyệt** (không bao giờ push lên GitHub). Nút **🔄 Tải model thực tế từ Key** tự lấy danh sách model Flash/Pro còn hỗ trợ.
- **Giao diện Split-Screen chuẩn Language Reactor**:
  - Desktop: Video cố định bên trái + Transcript/Mindmap/Từ vựng cuộn bên phải.
  - Mobile: Video ghim trên cùng + nội dung cuộn mượt bên dưới.
- **Shadowing Pro Controls**: **⏸ Tự dừng cuối câu** để nhại lại, **🔁 Lặp 1 câu**, tốc độ `0.6x – 1.5x`, phím tắt `Space` (play/pause), `R` (nghe lại câu), `L` (lặp câu), `←/→` (`±5s`).
- **4 Cấp Active Recall** + bôi đen dịch EN → VI & lưu từ vựng tức thì (giọng đọc Anh UK / Mỹ US).
- **Giữ nguyên 4 bài Macro Economics có sẵn** (Vietnam Boom 5 Years + ảnh Bán dẫn, Part 4 James UK, Part 3, Part 2) và Export/Import JSON.

## 🚀 Cách dùng nhanh trên điện thoại
1. Mở web: https://louisldt311-ctrl.github.io/english-shadowing-hub/
2. Bấm **`⚙️ Cài Gemini Key`** ở góc trên → dán API key từ [Google AI Studio](https://aistudio.google.com/apikey) (gói Free hỗ trợ tới **8 giờ video YouTube/ngày**!) → bấm **Lưu cài đặt**.
3. Bấm **`＋ Thêm YouTube`** → dán link → bấm **`✨ Lấy Transcript, Mindmap & Từ vựng`** → **`Lưu & Bắt đầu học`**!

*(Vẫn giữ đầy đủ cách dán transcript tay, upload `.srt`/`.vtt`/`.txt`, và script cục bộ `tools/fetch_youtube.py` làm phương án dự phòng.)*
