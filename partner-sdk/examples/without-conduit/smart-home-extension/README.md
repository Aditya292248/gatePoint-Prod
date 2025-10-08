# Smart home automation (without Conduit)

This folder runs the smart-home automation plan using plain `fetch` requests. It
provides a baseline you can inspect before upgrading the workflow with
`conduit-integrate-agent`.

## Usage

1. Optionally create a JSON file with plan overrides and set
   `SMART_HOME_PLAN_FILE` to its path.
2. Customize environment overrides such as `SMART_HOME_API_BASE_URL` or
   `SMART_HOME_DRY_RUN`.
3. Execute the workflow:

   ```bash
   npx ts-node run.ts
   ```

The script prints a summary of each HTTP request and the responses returned by
`https://mock.conduit.house`.
