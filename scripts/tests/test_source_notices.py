"""The search for permission notices in library sources (licenses/tools/source_notices.py)."""
import importlib.util
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("source_notices", Path(__file__).resolve().parents[2] / "licenses/tools/source_notices.py")
tool = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tool)

APACHE = "/*\n * Copyright 2019 VMware, Inc.\n * Licensed under the Apache License, Version 2.0\n */\n"
MIT = "/**\n * Copyright (c) 2004-2011 QOS.ch\n * Permission is hereby granted, free  of charge, to any person\n */\n"


class SourceNoticesTest(unittest.TestCase):
    def test_a_second_notice_that_the_jar_does_not_carry_is_found(self):
        found = tool.uncarried([("a/A.java", APACHE + MIT), ("a/B.java", APACHE)], "Apache License")
        self.assertEqual([(1, "Copyright (c) 2004-2011 QOS.ch", "a/A.java")], list(found.values()))

    def test_a_notice_whose_holder_is_carried_is_not_listed(self):
        self.assertEqual({}, tool.uncarried([("a/A.java", MIT)], "Copyright (c) 2004-2023 QOS.ch Sarl"))


if __name__ == "__main__":
    unittest.main()
