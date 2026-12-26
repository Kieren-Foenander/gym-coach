"""Guard against finished bench scenes being reused destructively."""
import ast
import unittest
from pathlib import Path

TREE = ast.parse(Path(__file__).with_name("trainer.py").read_text())
FUNCTIONS = {node.name: node for node in TREE.body if isinstance(node, ast.FunctionDef)}

class PaintReuseTest(unittest.TestCase):
    def test_derived_movements_skip_bench_finalization(self):
        for name in ("incline_dumbbell_curl", "leg_extension", "lying_leg_raise"):
            calls = [n for n in ast.walk(FUNCTIONS[name]) if isinstance(n, ast.Call)
                     and isinstance(n.func, ast.Name) and n.func.id == "bench_press"]
            self.assertEqual(len(calls), 1)
            self.assertTrue(any(k.arg == "setup_only" and isinstance(k.value, ast.Constant)
                                and k.value.value is True for k in calls[0].keywords), name)

    def test_setup_skips_both_destructive_paint_and_stage(self):
        fn = FUNCTIONS["bench_press"]
        guarded = set()
        for node in fn.body:
            if isinstance(node, ast.If) and ast.unparse(node.test) == "not setup_only":
                guarded.update(n.func.id for n in ast.walk(node) if isinstance(n, ast.Call)
                               and isinstance(n.func, ast.Name))
        self.assertTrue({"paint", "stage"} <= guarded)

if __name__ == "__main__":
    unittest.main()
