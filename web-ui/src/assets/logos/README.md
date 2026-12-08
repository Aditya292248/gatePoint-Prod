# Integration logos

Brand marks for the tools and AI clients Gatepoint connects to, drawn by `src/app/ui/BrandMark.tsx`.

- Source: [simple-icons](https://github.com/simple-icons/simple-icons) 16.40.0. The SVG data is CC0 1.0. Each file is the simple-icons path with the brand color simple-icons gives as its fill.
- The marks stay the trademarks of their owners. Gatepoint uses them only to identify the integration, not to suggest endorsement. Check the brand's own guidelines (GitHub, Atlassian, HubSpot and others publish theirs) before using a mark anywhere else.
- `gmail.png` is Gmail's current multicolor icon (2026), supplied by the workspace owner, scaled to 128 px wide. It replaces the one-color simple-icons Gmail mark.
- `openai.svg` (used for ChatGPT and Codex) is OpenAI's Blossom mark from [openai.com/brand](https://openai.com/brand/) (`Blossom_Light.svg`, downloaded December 2026). It is the mark exactly as published; only the clear-space guide lines and empty canvas of that file were dropped. Using it means agreeing to OpenAI's Marks usage terms, which the workspace owner accepted: use it only next to OpenAI's own products, unaltered (no recolouring, stretching or effects), with clear space, never more prominent than Gatepoint's own mark, and never in a way that suggests OpenAI endorses or partners with Gatepoint. Anything else needs permission from partnercomms@openai.com.
- `codex.png` is the Codex app icon, supplied by the workspace owner from a copy they made (OpenAI does not publish it as a download on its brand or Codex pages), scaled to 128 px. It is an OpenAI mark under the same usage terms as `openai.svg`, and it fills its tile because it has its own.
- simple-icons doesn't carry Slack or Microsoft Outlook, because those owners asked for removal. Those tools show their line icon instead. Add an official SVG here only with the owner's permission or under their published terms.
- File names are the connector ids (`gmail`, `calendar`, ...) or the client ids (`claude`, `claude-code`). To add one, drop in the SVG and add a line to the map in `BrandMark.tsx`.
