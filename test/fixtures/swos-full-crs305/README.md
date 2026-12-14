# Full SwOS `.b` fixture: CRS305-1G-4S+ on SwOS 2.19 (device capture)

`sfp.b` read from a **CRS305-1G-4S+** running **SwOS 2.19**. Full SwOS sends
`tmp` as 32 bits: cage 2 holds a module with DOM data (41°C), cages 1 and 3 hold
modules without it (`0xffffff80`, -128), and cage 4 is empty.

Module serials are replaced; everything else is as the switch sent it.
