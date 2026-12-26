# 🎧 English Shadowing Hub

Ứng dụng web tĩnh (chạy 100% miễn phí trên **GitHub Pages**) giúp luyện **Shadowing + Active Recall + Từ vựng** bằng **file Audio có sẵn** hoặc **bất kỳ video YouTube nào**!

## ✨ Tính năng chính
- **Thêm video YouTube bất kỳ**: dán link `youtube.com/watch?v=...`, `youtu.be/...`, `youtube.com/shorts/...` → nhúng player kèm chỉnh tốc độ (`0.5x – 1.5x`), tua `−5s / +5s`, phím tắt `Space` phát/dừng.
- **Click-to-Seek & Lặp 1 câu (Shadowing Loop)**: click mốc thời gian ở dòng transcript để nhảy thẳng đến đoạn đó; bấm `🔁` để lặp liên tục đúng 1 câu khó.
- **3 cách nạp Transcript cực dễ** (vì trình duyệt tĩnh bị YouTube chặn CORS nên không tự kéo phụ đề ngầm trực tiếp):
  1. **Paste trực tiếp** từ nút `...` → **Show transcript** của YouTube (tự nhận diện cả dạng có timestamp lẫn văn bản thường).
  2. **Upload file `.srt` / `.vtt` / `.txt`**.
  3. **Chạy helper Python** `tools/fetch_youtube.py` trên máy để xuất JSON rồi bấm **Import JSON** vào web.
- **4 Cấp độ Active Recall + Level 4 Mindmap**:
  - `Level 0`: Full Text
  - `Level 1`: Che từ khóa quan trọng
  - `Level 2`: Che ~50%
  - `Level 3`: Siêu khó (~80%) — chạm/di chuột vào ô xám để hé lộ
  - `Level 4`: Dàn ý Mindmap (có sẵn cho 4 bài Macro Economics, và ô ghi chú tự lưu + nút **Copy Prompt nhờ AI tóm tắt dàn ý** cho mọi video YouTube bạn thêm!)
- **Bôi đen dịch & lưu từ vựng tức thì**: nghe phát âm (Anh UK / Mỹ US), dịch EN → VI tự động, bấm **"+ Lưu vào Bảng Từ Vựng"** để lưu riêng cho từng bài.
- **Export / Import JSON**: sao lưu toàn bộ video đã thêm, từ vựng cá nhân và ghi chú Mindmap để chuyển qua lại giữa điện thoại & máy tính.
- **Dark / Light Mode** & tối ưu giao diện mobile.

## 📚 4 Bài học có sẵn
1. **Why Vietnam Will Boom For The Next 5 Years** (EP 412 • Vietcetera • kèm 14 thuật ngữ vĩ mô + Semiconductor Infographic)
2. **Part 4: Buying Opportunity or Warning Sign?** (James — British Smooth)
3. **Part 3: The Divergence**
4. **Part 2: The Property Ladder**

## 🛠️ Tùy chọn: Kéo transcript tự động bằng Python
```bash
pip install youtube-transcript-api
python tools/fetch_youtube.py "https://www.youtube.com/watch?v=VIDEO_ID" --title "Ten bai hoc"
```
Sau đó mở web → bấm **Import JSON** ở góc dưới thanh bên trái và chọn file `lesson_<VIDEO_ID>.json` vừa xuất.
