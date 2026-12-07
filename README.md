# fightmebackend

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run app.ts
```

This project was created using `bun init` in bun v1.1.4. [Bun](https://bun.sh) is a fast all-in-one JavaScript runtime.

## Beta registration

1. Set `BETA_STORE_REVIEW_CODE` and `BETA_INTERNAL_CODE` as backend secrets. Use distinct random values, at most 128 characters each. Share the review code only through the stores' review instructions, and keep it valid during review.
2. Apply the database migration with `bun run dbmig` before deploying the new backend.
3. Distribute the Expo build that sends the code in the JSON body of `POST /user/registerHero/:heroName`. Older builds cannot register after the backend update. Returning players with a saved hero are unaffected.

The `hero.beta_access_source` column records `store_review` or `internal`, never the code. Existing heroes and bots have no source. Do not log registration request bodies. Rate-limit registration at the public ingress where available.

This gate protects player registration only. It does not authenticate existing heroes or protect admin routes and WebSockets. Keep administrative endpoints off the public ingress.
