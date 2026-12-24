# Changelog

## [0.2.3](https://github.com/knowttl/tenable-axi/compare/v0.2.2...v0.2.3) (2026-12-24)


### Bug Fixes

* hide in hosted runs at least what 0.1 hid ([#74](https://github.com/knowttl/tenable-axi/issues/74)) ([1d650ec](https://github.com/knowttl/tenable-axi/commit/1d650ec69911d83a60fd878d8f6908fd57bf2da7))

## [0.2.2](https://github.com/knowttl/tenable-axi/compare/v0.2.1...v0.2.2) (2026-12-24)


### Bug Fixes

* refuse dotted key routes in hosted raw calls again ([#72](https://github.com/knowttl/tenable-axi/issues/72)) ([73f070d](https://github.com/knowttl/tenable-axi/commit/73f070d66e622b1bf56ab55e8880da24da744ba7))

## [0.2.1](https://github.com/knowttl/tenable-axi/compare/v0.2.0...v0.2.1) (2026-12-24)


### Bug Fixes

* hide secrets beside placeholders, own keys in any escape case, and own keys in hosted raw output ([#70](https://github.com/knowttl/tenable-axi/issues/70)) ([e6e9f54](https://github.com/knowttl/tenable-axi/commit/e6e9f546ae9ae8398083f9b785828c31741a6f3a))

## [0.2.0](https://github.com/knowttl/tenable-axi/compare/v0.1.10...v0.2.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* Without a write setting, named and raw writes now work from file and environment profiles, and raw writes may reach security administration routes outside hosted runs. Set writes.operations to [] to keep named writes off with raw writes on as before, set writes.allowWrites to false to turn both off, or set TENABLE_AXI_READ_ONLY=true to turn both off on any profile. A host keeps the old defaults by setting TENABLE_AXI_HOSTED=1 or TENABLE_AXI_CREDENTIAL_REVISION. An invalid TENABLE_AXI_SHOW_SECRETS value now fails with a file profile too. A 5xx answer to a write is now reported and journalled as OUTCOME_UNKNOWN instead of failed.

### Features

* let the key's Tenable role decide reads and writes, with optional restrictions and a secrets switch ([#69](https://github.com/knowttl/tenable-axi/issues/69)) ([83c3d3d](https://github.com/knowttl/tenable-axi/commit/83c3d3dafc99086f213f5f72047bd4922d78873c))


### Bug Fixes

* keep paging full offset pages when total is smaller than row count ([#61](https://github.com/knowttl/tenable-axi/issues/61)) ([97d8afe](https://github.com/knowttl/tenable-axi/commit/97d8afec6be8b3e82e116f8f8cf0b72dafedb197))
* leave Codex config.toml untouched when installing hooks ([#68](https://github.com/knowttl/tenable-axi/issues/68)) ([fe34ffb](https://github.com/knowttl/tenable-axi/commit/fe34ffbfa52dad9194292e97db685cc26692655f))
* list every command group for an unknown top-level command ([#64](https://github.com/knowttl/tenable-axi/issues/64)) ([301231c](https://github.com/knowttl/tenable-axi/commit/301231c00afb9255f28845427c597d835981c168))
* treat export start commands as reads ([#67](https://github.com/knowttl/tenable-axi/issues/67)) ([d761415](https://github.com/knowttl/tenable-axi/commit/d76141534dbde0fab5930ffc094d6d94bf9b7a42))

## [0.1.10](https://github.com/knowttl/tenable-axi/compare/v0.1.9...v0.1.10) (2026-12-02)


### Bug Fixes

* map finding cves display field to finding_cves ([#53](https://github.com/knowttl/tenable-axi/issues/53)) ([afcd6a9](https://github.com/knowttl/tenable-axi/commit/afcd6a9edf500bc508d33754de6f10faefd9863c))

## [0.1.9](https://github.com/knowttl/tenable-axi/compare/v0.1.8...v0.1.9) (2026-12-01)


### Bug Fixes

* send raw Tenable API writes directly ([#50](https://github.com/knowttl/tenable-axi/issues/50)) ([e29f633](https://github.com/knowttl/tenable-axi/commit/e29f633d219ffab9e8193a7f01e4be87013d9376))

## [0.1.8](https://github.com/knowttl/tenable-axi/compare/v0.1.7...v0.1.8) (2026-11-13)


### Features

* bind write confirmations to the host credential id and revision ([#46](https://github.com/knowttl/tenable-axi/issues/46)) ([79f6b2a](https://github.com/knowttl/tenable-axi/commit/79f6b2a0797b80abf4bf838630e2f2404d668bec))

## [0.1.7](https://github.com/knowttl/tenable-axi/compare/v0.1.6...v0.1.7) (2026-11-09)


### Features

* add guarded raw Tenable API commands ([#43](https://github.com/knowttl/tenable-axi/issues/43)) ([781d5d2](https://github.com/knowttl/tenable-axi/commit/781d5d2ea07b7314a311592de72c37b0497b995a))

## [0.1.6](https://github.com/knowttl/tenable-axi/compare/v0.1.5...v0.1.6) (2026-10-31)


### Features

* add bounded asset investigation with findings ([#38](https://github.com/knowttl/tenable-axi/issues/38)) ([2cfcc30](https://github.com/knowttl/tenable-axi/commit/2cfcc30cbcaaf6e9b00e0a2694573808de7bd08e))
* add bounded waiting for export creation and inventory status ([#37](https://github.com/knowttl/tenable-axi/issues/37)) ([a4e6b1a](https://github.com/knowttl/tenable-axi/commit/a4e6b1a3dda74ae1947d0d716fefcb5fb94b2620))


### Bug Fixes

* restore home executable identity and clarify unknown flags ([#35](https://github.com/knowttl/tenable-axi/issues/35)) ([6389663](https://github.com/knowttl/tenable-axi/commit/6389663365139d29dedae0d5f742507bd7083eeb))

## [0.1.5](https://github.com/knowttl/tenable-axi/compare/v0.1.4...v0.1.5) (2026-10-30)


### Bug Fixes

* preserve safe diagnostics for invalid Tenable responses ([#31](https://github.com/knowttl/tenable-axi/issues/31)) ([b2c5a6d](https://github.com/knowttl/tenable-axi/commit/b2c5a6dfd823e277928a0763475610740344f9ef))

## [0.1.4](https://github.com/knowttl/tenable-axi/compare/v0.1.3...v0.1.4) (2026-10-28)


### Bug Fixes

* provide a compact investigation guide for agents ([#29](https://github.com/knowttl/tenable-axi/issues/29)) ([406dc15](https://github.com/knowttl/tenable-axi/commit/406dc153753dcf53c829156b92dbadb61046a1d2))

## [0.1.3](https://github.com/knowttl/tenable-axi/compare/v0.1.2...v0.1.3) (2026-10-27)


### Features

* improve inventory output and diagnostics, add finding counts ([#22](https://github.com/knowttl/tenable-axi/issues/22)) ([9985aaf](https://github.com/knowttl/tenable-axi/commit/9985aafece69fd16b8b9fbc0dc3b2547a1a76f71))

## [0.1.2](https://github.com/knowttl/tenable-axi/compare/v0.1.1...v0.1.2) (2026-10-24)


### Bug Fixes

* clarify inventory filter, fields and finding paging help ([#19](https://github.com/knowttl/tenable-axi/issues/19)) ([aabf457](https://github.com/knowttl/tenable-axi/commit/aabf457adf576bc92f8a0faa7f0411cde1380a6a))
* hide private status metadata and project requested extra properties ([#21](https://github.com/knowttl/tenable-axi/issues/21)) ([d93d2d8](https://github.com/knowttl/tenable-axi/commit/d93d2d8d8da5de065508ba127cb2b04e518a2eb0))

## [0.1.1](https://github.com/knowttl/tenable-axi/compare/v0.1.0...v0.1.1) (2026-10-23)


### Features

* add agent session integrations and release packaging ([#15](https://github.com/knowttl/tenable-axi/issues/15)) ([da189c6](https://github.com/knowttl/tenable-axi/commit/da189c60d45a9b9823560bb959cb578a6c79dae3))
* add closed bounded Tenable transport and offline fakes ([#3](https://github.com/knowttl/tenable-axi/issues/3)) ([a1c215e](https://github.com/knowttl/tenable-axi/commit/a1c215ec812b2a8ecadff35fa9745cde68922d94))
* add Exposure Response initiative and combination commands ([#14](https://github.com/knowttl/tenable-axi/issues/14)) ([da12668](https://github.com/knowttl/tenable-axi/commit/da12668c2127a5941a76614e877d9071705d5ab6))
* add guarded attack exports and downloads ([#12](https://github.com/knowttl/tenable-axi/issues/12)) ([fbca94c](https://github.com/knowttl/tenable-axi/commit/fbca94c683b6b8887288a2db0ec96e14f77b4bc1))
* add inventory export jobs and secure chunk downloads ([#11](https://github.com/knowttl/tenable-axi/issues/11)) ([0328ff0](https://github.com/knowttl/tenable-axi/commit/0328ff07ffeb3ec37ac6fdbdc7e32c3107896654))
* add local credential profiles with offline auth and config commands ([#4](https://github.com/knowttl/tenable-axi/issues/4)) ([cb93cf7](https://github.com/knowttl/tenable-axi/commit/cb93cf774d290b1e3abc506c2fc046cd32705877))
* add platform tag management commands ([#13](https://github.com/knowttl/tenable-axi/issues/13)) ([888d19e](https://github.com/knowttl/tenable-axi/commit/888d19e0228025edf2b264fd14e3527bea905b67))
* **attack:** add attack path and technique search plus connector log reads ([#10](https://github.com/knowttl/tenable-axi/issues/10)) ([58aa11d](https://github.com/knowttl/tenable-axi/commit/58aa11d78f15731de1f5d4216f734cd725b1d10d))
* **exposure:** add tags, cards, home and doctor reads ([#8](https://github.com/knowttl/tenable-axi/issues/8)) ([886a26d](https://github.com/knowttl/tenable-axi/commit/886a26da8e263ba1a5d9569503df754561015a86))
* **inventory:** add bounded asset, finding, and software reads ([#7](https://github.com/knowttl/tenable-axi/issues/7)) ([9d9b654](https://github.com/knowttl/tenable-axi/commit/9d9b654973ec9323722a9cba3651ab48fb33410a))
* scaffold tenable-axi CLI and pinned API inventory ([#2](https://github.com/knowttl/tenable-axi/issues/2)) ([ba41eb5](https://github.com/knowttl/tenable-axi/commit/ba41eb5de62762781fa46c84dd1443b3c105c581))


### Bug Fixes

* handle Tenable inventory, deletion, and permission responses ([#17](https://github.com/knowttl/tenable-axi/issues/17)) ([68a175f](https://github.com/knowttl/tenable-axi/commit/68a175f780e21bc61a603839195b79f9f181c31d))
* preserve card overflow across paginated reads ([#16](https://github.com/knowttl/tenable-axi/issues/16)) ([925dc2d](https://github.com/knowttl/tenable-axi/commit/925dc2d9bcebacf913fee7801b5393bfde5cd90a))
