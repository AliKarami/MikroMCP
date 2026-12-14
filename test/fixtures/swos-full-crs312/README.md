# Full SwOS `.b` fixture: CRS312-4C+8XG on SwOS 2.19 (device capture)

`sys.b` read from a **CRS312-4C+8XG** running **SwOS 2.19**. Kept for its four
fan speeds and PHY temperature, which the CSS318 captures do not have.

Sanitized with the rules in `test/fixtures/swos-full-real/README.md`: system and
root bridge MACs, serial, identity and IP addresses are replaced. `amac` is all
zeros on the device.
