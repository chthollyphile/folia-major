---
name: online-song-omni-routing
description: Use when adding, refactoring, reviewing, or testing anything that exchanges data with an online music provider in Folia - search, playback, lyrics, catalogs, libraries, recommendations, account actions, mutations, provider identity - or when deciding whether a caller may use a provider directly, or implementing cross-provider aggregation, fallback, comparison, or migration.
---

# Online Song Omni Routing

Unless the feature is explicitly cross-provider, route all online-song data through `omni` (`src/services/onlineMusic/omni.ts`; shared types in `src/types/onlineMusic.ts`). Components, hooks, stores, and ordinary app services must not import a concrete provider, the provider registry, or a transport (Dedicatus D110, D131).

The contract and the rules live in `src/services/onlineMusic/README.md`. Read these sections before coding:

- "Routing rules": how to classify the change (single-provider, user-selected provider, cross-provider, provider implementation), examples for each, and the identity rule.
- "Public contract": which Omni method covers which capability, and what each returns.
- "接入一个新平台": adding a whole provider (a source mod under `sources/<id>/`).

What to keep in mind while working:

- Callers consume `UnifiedSong`, `OmniCollection`, `OmniPage`, `OmniLyricsResult`, `OmniAudioSource`, `OmniUser`, and `OmniError`; never provider-specific fields or envelopes.
- Online identity is `(sourceRef.kind: 'online', sourceRef.providerId, sourceRef.mediaId)`, not `song.id`. Compare, deduplicate, replace, and queue with `getPlaybackSourceRef`, `getPlaybackSongKey`, `isSamePlaybackSong` (`src/utils/appPlaybackGuards.ts`). Keep `providerId` on songs, collections, catalog references, cache keys, and mutation checks.
- Do not re-implement cancellation of late responses after the active provider changes; `omni` already drops them.
- For a provider change, verify the raw contract first (KuGou: `skills/kugou-provider-alignment/SKILL.md`) and keep normalization inside the provider.
- `navidromeService.ts` is a separate Subsonic service, not an Omni provider.

Tests: Omni tests for routing, provider tests for normalization; add focused cases for source identity, capability failures, and cross-provider deduplication or fallback when the change touches them. Fixtures must not present raw provider data as the public contract.
