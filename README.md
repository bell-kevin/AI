<a name="readme-top"></a>

https://bell-kevin.github.io/ai/

# AI Assistant

A free AI chatbot that runs entirely in your web browser. There is no server and no API key: the page downloads a small open model once, stores it in the browser's cache, and answers on your own device using [WebLLM](https://github.com/mlc-ai/web-llm) and WebGPU.

## How it works
- **Model:** [Qwen3.5 2B](https://huggingface.co/mlc-ai/Qwen3.5-2B-q4f16_1-MLC) (about 1 GB, downloaded once) on every device. If a device can't load it, the page falls back to Qwen3.5 0.8B (about 450 MB).
- **Answers** are deterministic: temperature 0 with a light repetition penalty, so the same question gets the same answer.
- **Lookups:** before answering, the page looks facts up and gives them to the model: today's date from the device, arithmetic from a built-in calculator, weather and air quality from [Open-Meteo](https://open-meteo.com/), weather alerts from the [National Weather Service](https://www.weather.gov/), recent earthquakes from the [USGS](https://earthquake.usgs.gov/), who wrote a book and an author's books from [Open Library](https://openlibrary.org/), what happened on a day in history from Wikipedia's "On this day", word meanings from the [Free Dictionary API](https://dictionaryapi.dev/) and [Wiktionary](https://en.wiktionary.org/), unit conversions, and a short [Wikipedia](https://en.wikipedia.org/) summary for other factual questions. All are free and need no key. Answers that used one show their sources.
- **Instant answers:** plain questions about the weather (including this weekend), weather alerts, air quality and the UV index, recent earthquakes, what happened on a day in history, who wrote a book, sunrise and sunset, holiday dates, currency conversions (European Central Bank rates via Frankfurter), a word's meaning, a calculation, a unit conversion, the date or time, or "who is" someone are answered straight from the lookup, even while another question waits for the model. The model starts loading as soon as the page opens, downloading it first if needed. During the first download the page shows the time left and offers instant questions to try.
- **Slow mode:** browsers that can't run the model on the graphics chip (Firefox on Android and Linux, for example) run Qwen3.5 0.8B on the processor with [wllama](https://github.com/ngxson/wllama) instead. It downloads about 530 MB and answers take about a minute on a phone. Add `?slowmode` to the address to try it in any browser.
- **First visit:** the download starts when you tap the message box or a suggestion, and a progress bar shows how far along it is. Later visits load the model from the browser's cache.
- **Replies** stream in word by word, and nothing you type leaves your device.
- **Browsers:** WebGPU is needed, so use a recent Chrome or Edge, Chrome on Android, or Safari 26 or newer. Other browsers see a message explaining this.

## Files
```
public/
├── index.html   # The chat page
├── script.js    # Chat logic and model loading
├── lookups.js   # Date, math, unit, weather, alert, air, earthquake, book, history, dictionary and Wikipedia lookups
├── worker.js    # Runs the model in a background thread
└── styles.css   # Styles
.github/workflows/pages.yml  # Publishes public/ to GitHub Pages
```

## Running it yourself
Serve the `public/` folder with any static web server, for example:
```bash
npx serve public
```
Then open the address it prints. Browsers only allow WebGPU on `localhost` or HTTPS pages.

## Hosting
The page is published to **GitHub Pages** by `.github/workflows/pages.yml` whenever `public/` changes on `main`. To use it in your own fork, open **Settings > Pages** and set **Source** to **GitHub Actions**.

## Contributing
Contributions are welcome! If you'd like to make improvements, please fork the repository and open a pull request. See `CONTRIBUTING.md` for more details.

## License
This project is licensed under the terms of the **GNU Affero General Public License v3.0**. See the `LICENSE` file for the full text.

Enjoy experimenting with your chatbot!

<p align="right"><a href="#readme-top">back to top</a></p>
