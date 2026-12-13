# Changelog

## [0.2.0](https://github.com/yoshinoriishii/drizzle-seam/compare/v0.1.3...v0.2.0) (2026-12-13)


### ⚠ BREAKING CHANGES

* make observations facts: drop failed entries and unbound identities ([#65](https://github.com/yoshinoriishii/drizzle-seam/issues/65))
* evaluate or reject value rules in stores, never skip them ([#62](https://github.com/yoshinoriishii/drizzle-seam/issues/62))
* throw instead of dropping an unresolvable ref() at setup ([#61](https://github.com/yoshinoriishii/drizzle-seam/issues/61))
* make sampling and membership agree for integer, timestamp and binary ([#60](https://github.com/yoshinoriishii/drizzle-seam/issues/60))
* identify rule markers by brand, never by shape ([#64](https://github.com/yoshinoriishii/drizzle-seam/issues/64))
* keep relation scopes complete and binding injective ([#57](https://github.com/yoshinoriishii/drizzle-seam/issues/57))

### Bug Fixes

* always verify declared expectations on auto-managed columns ([#56](https://github.com/yoshinoriishii/drizzle-seam/issues/56)) ([d338a4c](https://github.com/yoshinoriishii/drizzle-seam/commit/d338a4c7e69e0cd0fd498ae59f744acd592dfb77))
* evaluate or reject value rules in stores, never skip them ([#62](https://github.com/yoshinoriishii/drizzle-seam/issues/62)) ([bb822c6](https://github.com/yoshinoriishii/drizzle-seam/commit/bb822c6be630e4f0389fbdf43549e8c255cc8519))
* identify rule markers by brand, never by shape ([#64](https://github.com/yoshinoriishii/drizzle-seam/issues/64)) ([f24742d](https://github.com/yoshinoriishii/drizzle-seam/commit/f24742d0311dcc3bcafc8740ccdb05e017c86112))
* keep relation scopes complete and binding injective ([#57](https://github.com/yoshinoriishii/drizzle-seam/issues/57)) ([b531182](https://github.com/yoshinoriishii/drizzle-seam/commit/b531182222f9c591597cd406cf18d9569144b1fa))
* make observations facts: drop failed entries and unbound identities ([#65](https://github.com/yoshinoriishii/drizzle-seam/issues/65)) ([2c93f0c](https://github.com/yoshinoriishii/drizzle-seam/commit/2c93f0c637f1747c4ce5a97730db5e9e0e8812dd))
* make sampling and membership agree for integer, timestamp and binary ([#60](https://github.com/yoshinoriishii/drizzle-seam/issues/60)) ([ea32ff3](https://github.com/yoshinoriishii/drizzle-seam/commit/ea32ff3c73cd5f65c6424827e21283b195bac626))
* throw instead of dropping an unresolvable ref() at setup ([#61](https://github.com/yoshinoriishii/drizzle-seam/issues/61)) ([c94cd89](https://github.com/yoshinoriishii/drizzle-seam/commit/c94cd8949846318c5b0c2eeb5e7af7377506cd2e))


### Documentation

* state Seam's guarantees precisely ([#63](https://github.com/yoshinoriishii/drizzle-seam/issues/63)) ([5994944](https://github.com/yoshinoriishii/drizzle-seam/commit/5994944a620b3073ef6506f92f1d929f04b978c9))

## [0.1.3](https://github.com/yoshinoriishii/drizzle-seam/compare/v0.1.2...v0.1.3) (2026-12-12)


### Features

* make testWindow optional and require it only where time is judged ([#17](https://github.com/yoshinoriishii/drizzle-seam/issues/17)) ([d8bb794](https://github.com/yoshinoriishii/drizzle-seam/commit/d8bb7944256cf13f7ddd01897a111dd1d338ce21))

## [0.1.2](https://github.com/yoshinoriishii/drizzle-seam/compare/v0.1.1...v0.1.2) (2026-12-12)


### Bug Fixes

* **deps:** require drizzle-orm &gt;=0.45.2 ([#5](https://github.com/yoshinoriishii/drizzle-seam/issues/5)) ([f063d76](https://github.com/yoshinoriishii/drizzle-seam/commit/f063d7630b93e8fbe17474f4eb41ef720828b810))
