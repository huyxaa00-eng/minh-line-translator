# Minh LINE Translator — Cloudflare Worker (v2)

Webhook LINE tự động dịch tin nhắn văn bản sang tiếng Việt. Bản này bổ sung nhiều provider dịch nối tiếp, timeout, cache KV tùy chọn, xử lý lỗi webhook và log chẩn đoán.

## Cấu trúc
- `src/index.js` — Worker webhook, xác thực chữ ký LINE, dịch và trả lời.
- `wrangler.toml` — cấu hình Worker.

## Thiết lập bắt buộc
Cloudflare Dashboard → Workers & Pages → `minh-line-translator` → Settings → Variables and Secrets:

- `LINE_CHANNEL_SECRET` — Secret từ LINE Developers.
- `LINE_CHANNEL_ACCESS_TOKEN` — Secret access token của LINE Messaging API.

Không đặt token/secret trong source hoặc GitHub. Nếu từng bị lộ, hãy revoke và tạo mới.

## API dịch và thứ tự fallback
Worker thử lần lượt:
1. Google Cloud Translation (nếu đặt `GOOGLE_TRANSLATE_API_KEY`)
2. DeepL (nếu đặt `DEEPL_AUTH_KEY`)
3. Google Web Translate (không key, có thể bị rate-limit)
4. Lingva public instance 1
5. Lingva public instance 2
6. MyMemory

Provider lỗi HTTP, timeout hoặc trả kết quả rỗng sẽ được ghi log và chuyển provider tiếp theo. Không có dịch vụ miễn phí công khai nào đảm bảo luôn hoạt động; Google Web và các public instance có thể thay đổi/chặn truy cập. Để ổn định production, nên cấu hình Google Cloud Translation hoặc DeepL API.

### Tùy chọn API trả phí
- `GOOGLE_TRANSLATE_API_KEY` — Google Cloud Translation API đã bật và có billing.
- `DEEPL_AUTH_KEY` — DeepL API key. Key Free thường kết thúc bằng `:fx`, Worker tự chọn endpoint Free.

## Cache KV (tùy chọn)
Cache giúp giảm lượt gọi dịch lặp lại, giảm nguy cơ HTTP 429.
1. Wrangler: tạo namespace:
   `npx wrangler kv namespace create TRANSLATION_CACHE`
2. Copy namespace ID vào `wrangler.toml` trong binding bên dưới.
3. Hoặc tạo KV binding tên `TRANSLATION_CACHE` trong Dashboard → Settings → Bindings.

Nếu không cấu hình KV, bot vẫn chạy bình thường, chỉ không cache kết quả.

## Triển khai bằng Cloudflare Dashboard
1. Upload các file source lên GitHub hoặc tạo Worker mới, dán `src/index.js`.
2. Deploy.
3. Thêm 2 Secret bắt buộc và các API key tùy chọn.
4. LINE Developers → Messaging API → Webhook URL:
   `https://<worker-name>.<account-subdomain>.workers.dev/callback`
5. Save → Verify → bật Use webhook.

## Kiểm tra
- `GET /` trả JSON trạng thái dịch vụ.
- `GET /health` trả health status.
- `POST /callback` chỉ chấp nhận webhook LINE có chữ ký hợp lệ.

## Log
Cloudflare Dashboard → Worker → Observability → Logs. Tìm:
- `TRANSLATE_PROVIDER_FAILED` — provider và lỗi (429/403/timeout…)
- `TRANSLATE_SUCCESS` — provider thành công
- `TRANSLATE_ALL_PROVIDERS_FAILED` — toàn bộ dịch vụ lỗi
- `LINE_REPLY_FAILED` — lỗi gửi phản hồi LINE

Không ghi nội dung tin nhắn người dùng vào log.

## Lưu ý
- LINE reply token chỉ dùng một lần và có thời hạn ngắn. Worker chỉ thực hiện một lần reply cho mỗi event.
- Worker trả lời tin nhắn text; không tự dịch ảnh, sticker, audio hoặc file.
- Google Web Translate/MyMemory/Lingva là endpoint công khai, không có SLA và có thể thay đổi giới hạn.


## v3: Recommended stable translation setup

This Worker now prioritizes authenticated translation APIs. The public Google Web,
Lingva and MyMemory endpoints are unofficial fallbacks and may return HTTP 403/429/502.

### Google Cloud Translation Basic (v2)

1. Create/select a Google Cloud project: https://console.cloud.google.com/
2. Enable **Cloud Translation API** and configure billing/usage limits.
3. Create an API key in Google Cloud Credentials. Restrict it to Cloud Translation API
   and, where feasible, restrict its use to your Worker.
4. In Cloudflare Worker → Settings → Variables and Secrets, add:
   - `GOOGLE_TRANSLATE_API_KEY` (Secret): your Google Cloud API key
5. Save and deploy the Worker.

The Worker calls `POST https://translation.googleapis.com/language/translate/v2`
with target language `vi` and automatic source-language detection. API key auth is
supported by Cloud Translation Basic v2. Billing/quota must be configured in Google
Cloud; this is not guaranteed to be free.

Optional fallback:
- `DEEPL_AUTH_KEY` (Secret): DeepL API authentication key. The code uses the Free
  endpoint when the key ends in `:fx`, otherwise the Pro endpoint.

### Verify after deployment

- `GET /` should report version `3.0.0`.
- Send Chinese text to the LINE bot.
- In Cloudflare Observability, look for `TRANSLATE_SUCCESS` and provider
  `Google Cloud Translation Basic v2`.
- If it fails, inspect `TRANSLATE_PROVIDER_FAILED`; the Worker logs HTTP status and
  a short response excerpt (never logs the API key).

## GitHub Actions tự kiểm tra và deploy
Workflow `.github/workflows/deploy-worker.yml` sẽ chạy khi push lên nhánh `main` hoặc bấm chạy thủ công tại GitHub → Actions. Workflow kiểm tra cú pháp JavaScript rồi deploy Worker lên Cloudflare; GitHub Actions chỉ làm CI/CD, webhook bot vẫn được Cloudflare Workers host (Actions không phải server 24/7).

### Cài đặt một lần
1. Tạo GitHub repository và upload toàn bộ source ZIP đã giải nén, gồm thư mục `.github/workflows`.
2. Cloudflare Dashboard → My Profile → API Tokens → Create Token. Tạo token có quyền **Account / Workers Scripts / Edit** và chọn đúng tài khoản. Không chia sẻ token.
3. GitHub repository → Settings → Secrets and variables → Actions → New repository secret, thêm:
   - `CLOUDFLARE_API_TOKEN` — token vừa tạo.
   - `CLOUDFLARE_ACCOUNT_ID` — Account ID trong Cloudflare Dashboard.
4. Push source lên nhánh `main` hoặc vào Actions → **Check and deploy LINE Translator Worker** → Run workflow.
5. Lần đầu deploy, vào Worker Settings → Variables and Secrets và cấu hình `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN` (cùng API dịch tùy chọn). Không lưu các secret này trong GitHub source.
6. LINE Developers → Messaging API → Webhook URL đặt URL Worker, bật Use webhook và bấm Verify.

Nếu workflow báo thiếu quyền/token hoặc account ID, kiểm tra lại GitHub Secrets và quyền Workers Scripts: Edit của Cloudflare API Token.

\n## v4 sửa lỗi vận hành\n\n- Không thử gửi tin fallback lần hai khi LINE trả HTTP 401/403 vì access token lỗi; log sẽ báo `LINE_TOKEN_INVALID_OR_REVOKED`.\n- Hỗ trợ LibreTranslate do bạn tự cấu hình qua Worker Secrets: `LIBRETRANSLATE_URL` (URL instance, không thêm `/translate`) và tùy chọn `LIBRETRANSLATE_API_KEY`. Provider này được thử sau Google Cloud Translation/DeepL và trước các endpoint public cũ.\n- Đây không tự sửa được token LINE đang sai. Cần cấp token mới ở LINE Developers và cập nhật Secret `LINE_CHANNEL_ACCESS_TOKEN` trong Cloudflare.\n- Không có API dịch miễn phí công khai nào đảm bảo luôn chạy; LibreTranslate cần một instance hoạt động, còn Google Cloud/DeepL có thể cần key và billing.\n