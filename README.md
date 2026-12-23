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
