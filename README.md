# Speed Check

**Live (test site):** <https://tools.infy.click/Speed-Check/> · [How to use it](https://tools.infy.click/help.html#Speed-Check)

Internet speed test (ping, jitter, download, upload) that runs in the browser.
Part of [Jugaad Box](https://github.com/santoshkrsah/Jugaad-Box).

## Screenshots

The page on a computer, with sample numbers.

**Light mode**

![Speed Check in light mode](screenshots/light.png)

**Dark mode**

![Speed Check in dark mode](screenshots/dark.png)

## Notes

- Measures against Cloudflare's public speed servers
  (`speed.cloudflare.com/__down` and `__up`), so the web host's own speed and
  limits do not affect the result.
- The provider name and IP come from `speed.cloudflare.com/meta`. The IP is shown
  only when asked for and is never saved. Short names are in `PROVIDERS`.
- Time and data limits are in `LIMITS` at the top of `speed.js`.
- What each use needs for Good or Fair (video, calls, Microsoft Teams, office VPN,
  gaming, files) is in `USES` in `speed.js`.
- The dark/light button and footer come from `../theme.js` in the Jugaad Box repo.
- The result icons in `RESULTS` (`speed.js`) are from [Lucide](https://lucide.dev). Their
  licence is in `LICENSE-lucide.txt`.
