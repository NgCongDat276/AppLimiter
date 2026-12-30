# App Limiter CLI

> **Công cụ dòng lệnh (CLI) chạy trên Windows 10/11 giúp quản lý, cộng dồn và giới hạn thời gian chạy của ứng dụng, tự động khóa khi hết hạn và reset toàn bộ trạng thái vào 00:00 hàng ngày.**

---

## 📑 Mục lục

- [Tính năng nổi bật](#tính-năng-nổi-bật)
- [Yêu cầu hệ thống](#yêu-cầu-hệ-thống)
- [Cài đặt &amp; Build](#cài-đặt--build)
- [Hướng dẫn sử dụng CLI](#hướng-dẫn-sử-dụng-cli)
  - [1. Thêm ứng dụng (`add`)](#1-thêm-ứng-dụng-add)
  - [2. Xem danh sách (`list`)](#2-xem-danh-sách-list)
  - [3. Xem trạng thái (`status`)](#3-xem-trạng-thái-status)
  - [4. Cập nhật cấu hình (`update`, `enable`, `disable`)](#4-cập-nhật-cấu-hình-update-enable-disable)
  - [5. Xóa ứng dụng (`remove`)](#5-xóa-ứng-dụng-remove)
  - [6. Chạy Monitor (`start`, `stop`, `monitor-status`)](#6-chạy-monitor-start-stop-monitor-status)
  - [7. Tự khởi động cùng Windows (`autostart`)](#7-tự-khởi-động-cùng-windows-autostart)
  - [8. Xem nhật ký hoạt động (`logs`)](#8-xem-nhật-ký-hoạt-động-logs)
- [Nguyên lý hoạt động cốt lõi](#nguyên-lý-hoạt-động-cốt-lõi)
- [Cảnh báo an toàn dữ liệu](#cảnh-báo-an-toàn-dữ-liệu)
- [Kiểm thử (Tests)](#kiểm-thử-tests)

---

## Tính năng nổi bật

- ✅ **Chỉ giám sát ứng dụng được chỉ định:** Không bao giờ đếm hoặc can thiệp vào các ứng dụng ngoài danh sách cấu hình.
- ⏱️ **Cộng dồn thời gian thông minh:** Mở 20 phút rồi tắt, sau đó mở thêm 40 phút = 60 phút tổng cộng.
- 🛡️ **Hỗ trợ Multi-process:** Các trình duyệt như Chrome, Edge, Discord mở hàng chục process phụ nhưng chỉ được tính như 1 ứng dụng (không bị nhân thời gian theo số PID).
- 🔒 **Khóa chu kỳ & đóng app lịch sự:** Khi hết hạn sử dụng, monitor gửi yêu cầu đóng cửa sổ bình thường (`taskkill /PID`) và chờ tối đa 5 giây để app tự thoát an toàn trước khi dùng `taskkill /F` cho các tiến trình còn lại. Nếu app cố mở lại trong thời gian khóa, monitor sẽ tự động đóng lại.
- 🔔 **Thông báo Windows (Toast Notification) trước khi hết giờ:** Tự động hiện thông báo Windows khi còn **5 phút** và **1 phút** trước khi chạm ngưỡng (và thông báo khi bị khóa) để bạn kịp lưu công việc.
- 🔄 **Reset lúc 00:00 theo giờ máy tính cục bộ:** Đúng nửa đêm, toàn bộ thời gian đã dùng và trạng thái khóa của mọi app được reset về 0, cho phép sử dụng chu kỳ mới cho ngày mới. Cấu hình app không bị mất.
- 💤 **Bảo vệ khi máy tính Sleep/Shutdown:** Không tự suy diễn hay cộng thêm thời gian khi máy tính đang sleep hoặc khi monitor bị tắt.
- 🚫 **Chống chạy trùng monitor (Singleton Guard):** Ngăn chặn việc chạy 2 tiến trình monitor cùng lúc gây cộng đôi thời gian, tự động dọn dẹp stale lock nếu process trước bị crash.
- 🪟 **Tự khởi động cùng Windows (Task Scheduler):** Hỗ trợ chạy nền ẩn hoàn toàn khi đăng nhập Windows qua Task Scheduler không cần mở cửa sổ terminal.
- 📝 **Nhật ký sự kiện (Logging):** Tự động ghi log các sự kiện `LOCKED`, `UNLOCKED`, `DAY_RESET`, `PROCESS_CLOSE_FAILED` vào file log với cơ chế tự động xoay vòng kích thước (rotation).

---

## Yêu cầu hệ thống

- **Hệ điều hành:** Windows 10 hoặc Windows 11 (64-bit)
- **Node.js:** Phiên bản 18 trở lên (đã kiểm thử tương thích tốt trên Node v20/v22 LTS)
- **Quyền:** Tài khoản người dùng thông thường (không bắt buộc quyền Administrator cho các thao tác tiêu chuẩn)

---

## Cài đặt & Build

```powershell
# Di chuyển vào thư mục dự án
cd D:\APPS\Limiter

# Cài đặt các thư viện phụ thuộc
npm install

# Biên dịch mã nguồn TypeScript sang JavaScript
npm run build

# (Tùy chọn) Đăng ký lệnh `app-limit` và `app-limiter` trên toàn hệ thống
npm link
```

Sau khi `npm link`, bạn có thể gõ trực tiếp lệnh `app-limit` (hoặc `app-limiter`) từ bất kỳ terminal nào. Nếu không dùng `npm link`, bạn có thể chạy qua `node dist/cli.js` hoặc `npm run dev -- <command>`.

### Dùng song song nhiều phiên bản Node (với `nvm-windows`)

Vì `better-sqlite3` là native addon biên dịch theo từng phiên bản Node, nếu bạn thường xuyên chuyển `nvm` sang bản cũ hơn (như Node 16) để làm dự án khác, hãy dùng bộ launcher cố định Node 22 trong thư mục `bin/`:

- **`bin\app-limit.cmd`**: Tự động tìm bản `v22.*` mới nhất trong `%NVM_HOME%` để chạy CLI, hoàn toàn độc lập với phiên bản Node hiện hành của `nvm`. Thêm `D:\APPS\Limiter\bin` vào biến môi trường User `PATH` để gọi trực tiếp `app-limit` ở mọi nơi.
- **`bin\node22.cmd`**: Chạy các lệnh dev/build/test bằng Node 22 mà không cần đổi `nvm`:

```powershell
.\bin\node22.cmd npm run build
.\bin\node22.cmd npm test
```

---

## Hướng dẫn sử dụng CLI

### 1. Thêm ứng dụng (`add`)

Thêm một ứng dụng vào danh sách quản lý với thời lượng sử dụng (`--limit`) và thời lượng khóa (`--lock`).

```powershell
# Giới hạn Chrome: chạy 1 giờ, khóa 4 giờ
app-limit add chrome.exe --limit 1h --lock 4h

# Giới hạn Discord: chạy 45 phút, khóa 2 giờ
app-limit add Discord.exe --limit 45m --lock 2h

# Hỗ trợ các định dạng thời lượng: 30s, 15m, 1h, 1h30m, 2h45m
app-limit add notepad.exe --limit 30m --lock 1h
```

### 2. Xem danh sách (`list`)

Hiển thị toàn bộ các ứng dụng đã được cấu hình trong cơ sở dữ liệu:

```powershell
app-limit list
```

_Ví dụ output:_

```text
App                 Limit       Lock        Enabled   Created
-----------------------------------------------------------------
chrome.exe          1h          4h          Yes       2026-10-24 15:45:37
discord.exe         45m         2h          Yes       2026-10-24 16:10:02
notepad.exe         30m         1h          Yes       2026-10-24 16:15:20
```

### 3. Xem trạng thái (`status`)

Xem trạng thái sử dụng thực tế hôm nay của tất cả ứng dụng hoặc 1 ứng dụng cụ thể:

```powershell
# Xem bảng tổng quan tất cả app
app-limit status

# Xem chi tiết một ứng dụng cụ thể
app-limit status chrome.exe
```

_Ví dụ bảng tổng quan:_

```text
App                 Used        Limit       Lock        Status        Remaining
--------------------------------------------------------------------------
chrome.exe          35m         1h          4h          RUNNING       25m usage
discord.exe         0m          45m         2h          LOCKED        1h 12m lock
notepad.exe         0m          30m         1h          AVAILABLE     30m usage
```

_Ví dụ chi tiết một app:_

```text
Status Details: chrome.exe
----------------------------------------------------
Status:           RUNNING
Process Detected: Yes (running)
Today's Usage:    35m / 1h (58%)
Remaining Usage:  25m
Lock Duration:    4h
Locked Until:     None (available)
Monitoring:       Enabled
Configured At:    2026-10-24 15:45:37
```

### 4. Cập nhật cấu hình (`update`, `enable`, `disable`)

Bạn có thể chỉnh sửa lại giới hạn sử dụng, thời gian khóa hoặc tạm dừng theo dõi ứng dụng mà không cần xóa đi thêm lại:

```powershell
# Cập nhật thời gian sử dụng và thời gian khóa
app-limit update chrome.exe --limit 45m --lock 2h

# Tạm dừng theo dõi ứng dụng (không đóng, không đếm giờ)
app-limit disable chrome.exe
# Hoặc:
app-limit update chrome.exe --disable

# Bật lại theo dõi ứng dụng
app-limit enable chrome.exe
# Hoặc:
app-limit update chrome.exe --enable
```

> **Lưu ý:** Nếu ứng dụng đang trong trạng thái `LOCKED`, cấu hình giới hạn mới sẽ được áp dụng an toàn cho chu kỳ sử dụng kế tiếp.

### 5. Xóa ứng dụng (`remove`)

Xóa ứng dụng khỏi danh sách giám sát. Dữ liệu trạng thái của ứng dụng sẽ được dọn dẹp sạch:

```powershell
app-limit remove notepad.exe
```

### 6. Chạy Monitor (`start`, `stop`, `monitor-status`)

Tiến trình monitor thực hiện quét định kỳ (~1 giây/lần) để cộng dồn thời gian và áp dụng quy tắc khóa.

```powershell
# Khởi động monitor ở chế độ foreground (bấm Ctrl+C để dừng an toàn)
app-limit start

# Khởi động monitor chạy ngầm (background)
app-limit start -b

# Kiểm tra tình trạng tiến trình monitor đang chạy
app-limit monitor-status

# Dừng tiến trình monitor đang chạy (foreground hoặc background)
app-limit stop
```

### 7. Tự khởi động cùng Windows (`autostart`)

Bạn không cần mở cửa sổ PowerShell thủ công mỗi ngày. App Limiter tích hợp sẵn với **Windows Task Scheduler** để tự động khởi chạy monitor hoàn toàn ẩn trong nền khi bạn đăng nhập Windows:

```powershell
# Đăng ký tự khởi động ngầm khi đăng nhập Windows
app-limit autostart enable

# Kiểm tra tình trạng tác vụ tự khởi động
app-limit autostart status

# Hủy tự khởi động
app-limit autostart disable
```

### 8. Xem nhật ký hoạt động (`logs`)

Xem log sự kiện của monitor theo kiểu phân trang tương tự `git log` (mặc định mới nhất ở trên cùng; nhấn `Space`/`Enter` để cuộn tiếp, `q` để thoát):

```powershell
# Xem log có phân trang
app-limit logs

# Giới hạn 50 dòng mới nhất
app-limit logs -n 50

# Lọc theo mức log (INFO, WARN, ERROR)
app-limit logs -l WARN

# Hiển thị từ cũ đến mới và in trực tiếp không phân trang
app-limit logs --oldest --no-pager
```

---

## Nguyên lý hoạt động cốt lõi

### 1. State Machine (Máy trạng thái)

- **AVAILABLE:** Ứng dụng không chạy, không bị khóa, còn thời lượng cho phép.
- **RUNNING:** Ứng dụng đang có ít nhất 1 tiến trình chạy trên OS, thời gian được tính cộng dồn.
- **LOCKED:** Ứng dụng đã dùng hết giới hạn (`used >= limit`). Khi rơi vào trạng thái này, ứng dụng sẽ bị đóng ngay lập tức. Mọi nỗ lực mở lại trong thời gian khóa đều bị monitor đóng lại trong vòng 1 giây. Khi hết thời gian khóa (`now >= locked_until`), ứng dụng tự động chuyển về `AVAILABLE` với bộ đếm `used = 0` cho chu kỳ mới.

### 2. Ranh giới nửa đêm (Local Midnight 00:00)

- Múi giờ sử dụng là **giờ địa phương của Windows** (Local Calendar Date `YYYY-MM-DD`).
- Ngay khi phát hiện bước sang ngày mới (hoặc khi bật máy sau nửa đêm):
  - Mọi ứng dụng đang bị `LOCKED` được mở khóa ngay lập tức.
  - Bộ đếm thời gian sử dụng được reset về 0.
  - Cấu hình trong bảng `apps` được giữ nguyên vẹn.
  - Nếu ứng dụng đang chạy xuyên qua nửa đêm, thời gian được phân chia chuẩn xác: số phút trước 00:00 tính cho ngày cũ, số phút sau 00:00 tính cho ngày mới.

### 3. Vị trí lưu trữ dữ liệu

- **Cơ sở dữ liệu SQLite:** `%LOCALAPPDATA%\AppLimiter\app-limiter.db`
- **File Singleton Lock:** `%LOCALAPPDATA%\AppLimiter\monitor.lock`
- **File Nhật ký Log:** `%LOCALAPPDATA%\AppLimiter\logs\app-limiter.log`

---

## Cảnh báo an toàn dữ liệu

> ⚠️ **QUAN TRỌNG:**
> Khi ứng dụng chạm ngưỡng giới hạn thời gian, App Limiter sẽ hiện thông báo trước **5 phút** và **1 phút**, sau đó gửi yêu cầu đóng cửa sổ lịch sự (chờ tối đa 5 giây) rồi mới dùng `taskkill /F` cho các tiến trình chưa thoát.
>
> **Nếu bạn không kịp lưu dữ liệu trong thời gian chờ, dữ liệu chưa lưu (như file chưa Save, tab làm việc dang dở) vẫn có thể bị mất khi force-kill.**
>
> - Hãy cấu hình thời gian phù hợp và chủ động lưu tài liệu làm việc.
> - Khuyến nghị thử nghiệm trước với các ứng dụng giải trí hoặc công cụ đơn giản (như Notepad, trình duyệt) với thời lượng ngắn (`--limit 1m --lock 2m`) trước khi áp dụng lâu dài.

---

## Kiểm thử (Tests)

Toàn bộ logic nghiệp vụ (State Machine, Clock, Date Boundary, Singleton Guard, SQLite Repositories, Logger, Usage Service, Autostart) đều có kiểm thử tự động với 100% test pass:

```powershell
# Chạy bộ unit tests
npm test

# Chạy test ở chế độ theo dõi file thay đổi
npm run test:watch
```
