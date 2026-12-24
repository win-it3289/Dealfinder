# Pakka

Finds the **cheapest option that's actually worth buying** across e-commerce platforms. An offer only counts if it has:

1. **Good ratings**: meets your minimum star rating and number of ratings. On Auto, that's 100 ratings, 30 above ₹20,000 and 10 above ₹75,000, because costly items sell less
2. **A trusted seller**: platform-fulfilled, brand store, or an established seller with clear returns
3. **Genuine reviews**: verified purchases, a natural spread of star ratings, detailed reviews, and independent reviews from Reddit and review sites

Off-brand and generic products are included when they pass these checks. You can search with a **name**, a **description**, a **photo** (click, drag and drop, or paste), or any mix of them.

## Completely free

| Part | What it uses | Cost |
|---|---|---|
| AI model | **Gemma 3 4B** (open source), running on your PC through **Ollama** | Free, offline |
| Web search | **Tavily** search API | Free plan: 1,000 credits/month, no card. Each search here uses about 3–4 credits, so roughly 250 searches a month |

## Setup (one time)

1. Install Ollama from https://ollama.com, or with `winget install Ollama.Ollama`. Then download the model, about 3.3 GB:

   ```powershell
   ollama pull gemma3:4b
   ```

2. Get a free Tavily key at https://tavily.com, then paste it into the `.env` file in this folder:

   ```
   TAVILY_API_KEY=tvly-xxxxxxxx
   ```

3. Install and start the app:

   ```powershell
   npm install
   ```

   ```powershell
   npm start
   ```

   Open http://localhost:3000. If something is still missing, a yellow "Finish setup" box tells you what.

## How it works

1. If you add a photo, the local model identifies the product.
2. Tavily searches your region's stores for the exact product, and searches the wider web for independent reviews.
3. The app reads the price, rating and number of ratings from each listing. The local model judges how trustworthy each seller is and whether the reviews look genuine.
4. The app checks every number the model gives against the listing's own text, so made-up figures get discarded. It also applies your rating, review-count and budget minimums. Listings must match the product first (model number, size, key features, not an accessory), and only then are they sorted by price. Sellers rated below 3 out of 5 are always rejected. If a store page doesn't show a rating, the listing appears separately and is never the winner.

## Tips

- The price-sorted list shows within a few seconds. Trust and review checks then fill in one by one, cheapest first, and finish in under a minute.
- Repeating a search within an hour is instant. Store pages are reused for 6 hours, so changing filters doesn't use Tavily credits either. Both caches clear when the app restarts.
- Trust checks use **Llama 3.2 3B** (`JUDGE_MODEL` in `.env`). It fits entirely on a 4 GB GPU and runs about 4× faster than Gemma 3 4B with similar accuracy, so a full search takes about 40 seconds. Gemma 3 4B still handles photos. To compare models yourself, run `node bench/quality.mjs <model>`.
- Code also flags signs of fake reviews: a near-perfect rating from few ratings, discounts of 80% or more, sellers under a year old, and low seller ratings. Two or more signs and a listing falls short.
- A bigger model gives better judgements if your PC can handle it. For example, run `ollama pull gemma3:12b`, then set `OLLAMA_MODEL=gemma3:12b` in `.env`. Pick a model that supports images if you want photo search.
- Prices and ratings change constantly. Always confirm on the store before buying.
- To add stores or regions, edit `REGIONS` in `server.js`.

## Host it online and install it on Android

Online, the AI runs on Groq's free API instead of Ollama, so the app fits a free server. Local use is unchanged.

1. Create a free API key at https://console.groq.com and paste it after `GROQ_API_KEY=` in `.env.render`. That file also holds your Tavily key and a generated passcode. Git ignores it, so it is never uploaded.
2. Put this folder in a public GitHub repository. No keys are in the code.
3. On https://render.com choose **New > Web Service > Public Git Repository** and paste the repository address. Settings:
   - Language: Node
   - Build command: `npm ci`
   - Start command: `npm start`
   - Instance type: Free
   - Environment variables: the three lines from `.env.render`
4. Open the `https://….onrender.com` address in Chrome on your phone, enter the passcode, then tap **Install app** (or Chrome's menu > Add to Home screen).

Good to know:
- The free server sleeps after 15 minutes without use and takes about a minute to wake.
- A search uses 4 Tavily credits, so 1,000 free credits is about 250 searches a month. Tapping a "Find on …" button uses 1 more to look up that product's page. Groq has its own daily limit.
- Services made from a public repository address don't update themselves: after pushing changes, press **Manual Deploy** on Render.

## Track prices (optional)

Tap **Track price** under a result. Pakka saves that product's price once a day, charts it on the **Tracked** page, and emails you when it falls 3% or more below its highest price since the last email. Without the settings below, the buttons stay hidden and everything else works as before.

| Part | What it uses | Cost |
|---|---|---|
| Stored prices | **PostgreSQL** on Neon | Free plan, no card |
| Email | **Resend** | Free plan. Without your own domain it only sends to the address you signed up with |
| Daily check | A **GitHub Actions** timer that wakes the server | Free for public repositories |

1. Create a project at https://neon.com and copy its connection string.
2. Sign up at https://resend.com with the email address that should get the alerts, then create an API key.
3. Make up a random text of 16 or more characters. This is your check token.
4. On Render, add the environment variables `DATABASE_URL` (the Neon string), `RESEND_API_KEY`, `ALERT_EMAIL` (your Resend address) and `CHECK_TOKEN`, then deploy. The tables are created by themselves.
5. On GitHub, open the repository's **Settings > Secrets and variables > Actions** and add two repository secrets: `PAKKA_URL` (your `https://….onrender.com` address) and `CHECK_TOKEN` (the same text as on Render).
6. To test it, open the **Actions** tab, choose **Check prices**, then **Run workflow**.

Good to know:
- Adding a product uses up to 2 Tavily credits. The daily check uses 1 credit for every 5 products, so 10 products use about 60 a month. You can track up to 50.
- Some store pages don't show a price on some days. Those days are left out of the chart.
- GitHub pauses the timer after 60 days without activity in the repository. It can be switched back on in the **Actions** tab.
- To run the database tests, set `TEST_DATABASE_URL` to an empty PostgreSQL database. The tests delete the tables in it, so never use your real one.
