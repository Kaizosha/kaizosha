# Kaizōsha website

Static site for kaizosha.org and the source of the design core shared by the
product sites. There is no build: Cloudflare Pages publishes the repository
root on every push to `main`.

```sh
python3 tools/dev-server.py 5173     # preview at http://127.0.0.1:5173
node tools/site.mjs fix              # sync shared files to sibling repos, stamp asset hashes, check
node --test 'tools/*.test.mjs'       # contract, mutation, behaviour and browser tests
```

`tools/site.mjs` is the contract: the list of sites, which files are shared,
and every rule a page must satisfy. Its messages say how to fix what they
report. Sibling repositories are expected next to this one; a missing one is
skipped. Browser tests run when Playwright is installed
(`npm i --no-save playwright`).
