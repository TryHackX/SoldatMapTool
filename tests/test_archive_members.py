import importlib.util
import io
import tempfile
import unittest
from pathlib import Path
from unittest import mock

source = Path(__file__).resolve().parents[1] / "scripts" / "archive-members.py"
spec = importlib.util.spec_from_file_location("archive_members", source)
members = importlib.util.module_from_spec(spec)
spec.loader.exec_module(members)

POLISH = """
UNRAR 7.13 x64 PL freeware   Copyright (c) 1993-2025 Alexander Roshal

Archiwum: set.part1.rar
Szczegóły: RAR 5, wolumin 1

       Nazwa: maps\\one.pms
         Typ: Plik
     Rozmiar: 900
   Spakowany: 865
     Stopień: -->
   Zmieniony: 2023-11-14 23:13:20,000000000
  Pack-CRC32: 67490B7D

Archiwum: set.part2.rar
Szczegóły: RAR 5, wolumin 2

       Nazwa: maps\\one.pms
         Typ: Plik
     Rozmiar: 900
   Spakowany: 35
     Stopień: <--
   Zmieniony: 2023-11-14 23:13:20,000000000
       CRC32: 587D0EA0

       Nazwa: scenery-gfx\\żółw.png
         Typ: Plik
     Rozmiar: 10
     Stopień: 100%
   Zmieniony: 2023-11-14 23:13:20,000000000
       CRC32: 5D8B6420

       Nazwa: maps
         Typ: Katalog
   Zmieniony: 2023-11-14 23:13:20,000000000
"""
ENGLISH = POLISH
for polish, english in {"Nazwa": "Name", "Typ": "Type", "Plik": "File", "Katalog": "Directory", "Rozmiar": "Size",
                        "Spakowany": "Packed size", "Stopień": "Ratio", "Zmieniony": "mtime"}.items():
    ENGLISH = ENGLISH.replace(polish, english)


class Listing:
    """UnRAR printing a listing"""
    def __init__(self, text, encoding):
        self.stdout = io.BytesIO(text.replace("\n", "\r\n").encode(encoding))

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def wait(self):
        return 0

    def poll(self):
        return 0


class RarListingTests(unittest.TestCase):
    def records(self, text, encoding="utf-8"):
        with tempfile.TemporaryDirectory(prefix="sms-rar-") as folder:
            volume = Path(folder) / "set.part1.rar"
            volume.write_bytes(b"Rar!")
            with mock.patch.object(members, "unrar_path", return_value=str(volume)), \
                    mock.patch.object(members.subprocess, "Popen", side_effect=lambda *_a, **_k: Listing(text, encoding)):
                return members.list_rar_records([str(volume)])[2]

    def test_both_languages_give_each_file_once_with_the_checksum_of_the_whole_file(self):
        for text in (POLISH, ENGLISH):
            for encoding in ("utf-8", "utf-16le"):
                found = self.records(text, encoding)
                self.assertEqual([entry[:3] for entry in found],
                                 [("maps\\one.pms", 900, 0x587D0EA0), ("scenery-gfx\\żółw.png", 10, 0x5D8B6420)])
                self.assertTrue(all(entry[3] > 0 for entry in found))

    def test_a_listing_that_cannot_be_trusted_is_refused(self):
        for text in (POLISH.replace("CRC32: 5D8B6420", "BLAKE2: 00"), POLISH.replace("Typ: Plik", "Typ: Dowiązanie"),
                     POLISH.replace("Nazwa", "Nom"), POLISH.replace("Rozmiar: 10", "Rozmiar: 99999999999")):
            with self.assertRaises(ValueError):
                self.records(text)


if __name__ == "__main__":
    unittest.main()
