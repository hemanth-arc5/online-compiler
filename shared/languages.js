// One central language catalogue. Add a language by adding an entry and its image.
export const LANGUAGES = {
  c: {
    image: "online-ide-c:local", extension: "c",
    compile: ["sh", "-lc", "set -eu; mkdir -p .build; find . -type f -name '*.c' -print0 | xargs -0 -r gcc -O2 -pipe -o .build/program; [ -x .build/program ] || { echo 'No .c files found' >&2; exit 2; }"],
    run: ["/workspace/.build/program"]
  },
  cpp: {
    image: "online-ide-cpp:local", extension: "cpp",
    compile: ["sh", "-lc", "set -eu; mkdir -p .build; find . -type f \\( -name '*.cpp' -o -name '*.cc' -o -name '*.cxx' \\) -print0 | xargs -0 -r g++ -std=c++20 -O2 -pipe -o .build/program; [ -x .build/program ] || { echo 'No C++ source files found' >&2; exit 2; }"],
    run: ["/workspace/.build/program"]
  },
  python: { image: "online-ide-python:local", extension: "py", compile: null, run: ["python3"] },
  java: {
    image: "online-ide-java:local", extension: "java",
    compile: ["sh", "-lc", "set -eu; mkdir -p .build/classes; find . -type f -name '*.java' -print0 | xargs -0 -r javac -d .build/classes; [ -n \"$(find .build/classes -name '*.class' -print -quit)\" ] || { echo 'No Java source files found' >&2; exit 2; }"],
    run: ["java", "-cp", "/workspace/.build/classes"]
  },
  javascript: { image: "online-ide-node:local", extension: "js", compile: null, run: ["node"] },
  typescript: {
    image: "online-ide-typescript:local", extension: "ts",
    compile: ["sh", "-lc", "set -eu; mkdir -p .build/tsout; find . -type f -name '*.ts' -not -path './node_modules/*' -print0 | xargs -0 -r tsc --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --skipLibCheck --rootDir . --outDir .build/tsout; [ -f \".build/tsout/${ENTRY_FILE%.ts}.js\" ] || { echo 'Entry TypeScript file did not compile' >&2; exit 2; }"],
    run: ["node"]
  },
  go: {
    image: "online-ide-go:local", extension: "go",
    compile: ["sh", "-lc", `set -eu; mkdir -p .build; if [ -f go.mod ]; then target=.; entry_dir=$(dirname "\${ENTRY_FILE:-.}"); [ "$entry_dir" = . ] || target="./$entry_dir"; go build -o .build/program "$target"; else find . -maxdepth 1 -type f -name '*.go' -print0 | xargs -0 -r go build -o .build/program; fi; [ -x .build/program ] || { echo 'No Go source files found' >&2; exit 2; }`],
    run: ["/workspace/.build/program"]
  },
  rust: {
    image: "online-ide-rust:local", extension: "rs",
    compile: ["sh", "-lc", "set -eu; mkdir -p .build; if [ -f Cargo.toml ]; then cargo build --release; name=$(awk -F'\"' '/^name = /{print $2; exit}' Cargo.toml | tr '-' '_'); cp \"target/release/$name\" .build/program; else rustc -O \"$ENTRY_FILE\" -o .build/program; fi"],
    run: ["/workspace/.build/program"]
  },
  php: { image: "online-ide-php:local", extension: "php", compile: null, run: ["php"] },
  ruby: { image: "online-ide-ruby:local", extension: "rb", compile: null, run: ["ruby"] }
};

export const EXTENSION_LANGUAGE = Object.fromEntries(
  Object.entries(LANGUAGES).map(([name, config]) => [config.extension, name])
);
