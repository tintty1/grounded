# grounded

Quy trình làm feature trong repo lớn, phức tạp: **lên plan → điều tra có điểm dừng → nhiều PR nhỏ → mỗi PR có bằng chứng và được một model khác review → `gd finish` từ chối nếu thiếu bằng chứng.**

Lấy ý tưởng từ [100x-engineer-skill](https://github.com/DeadInternetStudios/100x-engineer-skill), nhưng làm cho repo của team và quy trình PR thay vì prototype một người. Xem `NOTICE.md`.

## Giải quyết vấn đề gì

| Vấn đề | Cách xử lý |
|---|---|
| Đọc mãi vẫn không hiểu, đành chọn đại | Phiếu điều tra: quyết định cần ra, các phương án, thí nghiệm rẻ nhất, dự đoán, giới hạn thời gian. Dừng khi câu trả lời không còn làm đổi lựa chọn |
| Chọn đại mà không để lại dấu vết | `gd decide`: mỗi lựa chọn có nhãn đã đo / suy luận / đoán, cho biết đảo lại tốn bao nhiêu. Chỗ đoán tốn kém bắt buộc có dây bẫy (`ASSUMPTION D3`) trong code |
| Không biết đoạn code dùng để làm gì | `gd knockout`: xóa thử đoạn đó trong worktree tạm rồi xem test nào đỏ |
| Sót file cần sửa | `gd cochange`, `gd blast`: các file hay đổi cùng nhau, và file nằm ngoài plan |
| Test luôn pass vì chỉ test chính cái vừa viết | `gd redfirst`: test mới phải fail trên base **với đúng thông báo lỗi đã nêu**, rồi pass trên HEAD |
| Agent tự tóm tắt "xong" từ trí nhớ | `gd evidence`: chạy proof ở một commit cụ thể, và bằng chứng thành stale khi code đổi |
| Agent tự review code của mình | `gd review`: reviewer là model khác, chỉ nhận diff, asks và bảng quyết định. Mỗi finding phải accept, reject (kèm `evidence:`) hoặc defer |
| Giao diện chỉ được nhìn một lần | `gd shots`, `gd polish`: chụp nhiều kích thước màn hình kèm các check đo được (scroll ngang, chữ bị cắt, nút quá nhỏ, ảnh hỏng, lỗi console/HTTP). Mỗi vòng polish có một model khác nhìn screenshot rồi chấm. Chỉ chạy cho PR có dòng `UI:` trong plan |
| PR description viết theo trí nhớ | `gd finish`: kiểm tra mọi điều kiện, rồi viết PR body từ các file đã lưu. Chỗ đoán được đưa lên đầu cho reviewer |

## Cài đặt

Cần Node 22 trở lên và git.

```bash
scripts/install.sh --dry-run   # xem trước
scripts/install.sh             # link skills vào ~/.claude/skills và gd vào ~/.local/bin
scripts/install.sh --uninstall
```

Script chỉ tạo symlink, không bao giờ ghi đè file thật. Với Codex hoặc agent khác: `--skills-dir ~/.agents/skills`.

Đặt reviewer là một model khác với model đang code (làm một lần cho mỗi repo):

```bash
gd config set review.command "codex exec -"     # hoặc: claude -p --model <model khác>
```

Nếu không đặt, skill `grounded-review` sẽ chạy reviewer bằng subagent dùng model khác.

Phần giao diện chỉ cần khi PR có màn hình:

```bash
gd browsers                                    # cài Playwright + Chromium một lần, vào thư mục grounded
gd config set ui.baseUrl http://localhost:3000
gd config set polish.command "<model khác, đọc được file ảnh>"   # tùy chọn
```

## Dùng

Trong Claude Code:

```text
/grounded Thêm xuất hóa đơn ra CSV cho trang billing
/grounded-investigate Retry trong PaymentClient có ai phụ thuộc không?
/grounded-review
/grounded-polish
```

Một vòng đầy đủ bằng tay, để hiểu skill làm gì:

```bash
gd init invoice-export --title "Invoice CSV export"
$EDITOR "$(gd plan path)"           # goal, asks có Proof, riskiest unknown, PRs có Files
gd plan check
gd review prompt --plan && gd review run --plan    # pre-mortem plan

git checkout -b invoice-export/pr1
gd pr start PR1
gd investigate open "Totals tính trước hay sau thuế?"
gd knockout src/billing/total.ts:40-52 -- npm test
gd investigate close I1 --answer "sau thuế: test tax_total đỏ" --changed yes
gd decide add "Làm tròn từng dòng, không làm tròn tổng" --why "..." --confidence guess --reverse costly --tripwire "ASSUMPTION D1 log in exportCsv"
# viết test (có thông báo lỗi riêng) + code, commit
gd redfirst --expect "CSV_TOTAL_MISMATCH" -- npm test -- invoice
gd evidence A1
gd blast
# PR có dòng "UI: /billing/invoices" trong plan, dev server đang chạy:
gd polish prompt && gd polish run   # chụp, rồi judge nhìn screenshot; viết triage.md, sửa, lặp lại
gd shots --final                    # phải không còn lỗi
gd review prompt && gd review run   # rồi viết triage.md, sửa, lặp lại
gd finish                           # in PR body và lưu vào .grounded/features/<slug>/
```

`gd status` cho biết đang ở đâu và bước tiếp theo. `gd help` liệt kê mọi lệnh.

## Lưu ở đâu

Mọi thứ nằm trong `.grounded/` ở gốc repo. Thư mục này được thêm vào `.git/info/exclude`, nên không đụng tới `.gitignore` của team và không lọt vào commit. Phần đồng đội cần thấy (bảng quyết định, bằng chứng, kết quả review) nằm trong PR body do `gd finish` viết.

## Giới hạn

- `gd` kiểm tra rằng bằng chứng tồn tại, chạy ở đúng commit và chưa stale. Nó không chứng minh proof của bạn đúng: một proof yếu vẫn pass. Plan review (pre-mortem) có nhiệm vụ bắt điều này.
- `redfirst` và `knockout` chạy trong worktree tạm. Các thư mục dependency (`node_modules`, `.venv`, `vendor`) được symlink sang từ checkout chính. Repo cần build hoặc codegen phức tạp có thể phải cấu hình thêm (`gd config set depDirs ...`) hoặc dùng `--tests`.
- Các check giao diện đo được những chỗ hỏng, không đo được cái xấu. Phần đó là việc của judge.
- Screenshot được lưu kèm hash, nên ảnh bị thay sau khi đo sẽ bị phát hiện. Tuy vậy, agent và tool chạy chung một máy, nên agent cố tình gian lận vẫn có thể giả bằng chứng. Bước kiểm tra cuối cùng vẫn là bạn tự xem.

## Phát triển

```bash
npm test
```
