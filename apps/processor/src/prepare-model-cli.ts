import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { prepareModel } from "./prepare-model";

const [directory, processor] = process.argv.slice(2);
if (!directory || !processor)
  throw new Error("Usage: prepare-model DIRECTORY PROCESSOR_ROOT");

await prepareModel(directory, {
  source: process.env.NEOREAD_BUILD_LAYOUT_MODEL,
  convert(input, output) {
    const python = findPython();
    const venv = join(dirname(input), "venv");
    execFileSync(python, ["-I", "-m", "venv", venv], {
      stdio: "inherit",
    });
    const executable =
      process.platform === "win32"
        ? join(venv, "Scripts", "python.exe")
        : join(venv, "bin", "python");
    execFileSync(
      executable,
      [
        "-I",
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        "--only-binary=:all:",
        "-r",
        join(processor, "convert-model-requirements.txt"),
      ],
      { stdio: "inherit" },
    );
    execFileSync(
      executable,
      ["-I", join(processor, "convert-model.py"), input, output],
      { stdio: "inherit" },
    );
  },
});

type PythonCommand = [executable: string, ...args: string[]];

function findPython(): string {
  const versions = ["3.15", "3.14", "3.13", "3.12"];
  const override = process.env.NEOREAD_BUILD_PYTHON;
  const candidates: PythonCommand[] = override
    ? [[override]]
    : process.platform === "win32"
      ? [
          ["python"],
          ["py", "-3"],
          ...versions.map<PythonCommand>((version) => ["py", `-${version}`]),
        ]
      : [
          ["python3"],
          ...versions.map<PythonCommand>((version) => [`python${version}`]),
        ];
  const check = [
    "import os, sys, sysconfig",
    "version = f'{sys.version_info.major}.{sys.version_info.minor}'",
    `supported = version in ${JSON.stringify(versions)}`,
    "if not (supported and sys.implementation.name == 'cpython'",
    "        and not sysconfig.get_config_var('Py_GIL_DISABLED')):",
    "    sys.exit(1)",
    "print(os.path.realpath(sys.executable))",
  ].join("\n");
  // Relocatable Python installations can fail to seed a venv through a symlink.
  for (const [executable, ...args] of candidates) {
    const probe = spawnSync(executable, [...args, "-I", "-X", "utf8", "-c", check], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    if (probe.status === 0) return probe.stdout.replace(/\r?\n$/, "");
  }
  throw new Error(
    "版面模型转换需要 CPython 3.12–3.15 和 venv。请安装 Python、设置 NEOREAD_BUILD_PYTHON，或通过 NEOREAD_BUILD_LAYOUT_MODEL 提供预转换模型。",
  );
}
