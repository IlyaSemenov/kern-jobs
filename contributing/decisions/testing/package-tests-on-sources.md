# Package tests on the sources

The tests in `tests/` import the package by its name, `kern-jobs`, and the test configuration resolves the name to `src/`, such as `paths` of `tests/tsconfig.json` for the type check:

```json
{
  "compilerOptions": {
    "paths": {
      "kern-jobs": ["../src"]
    }
  }
}
```

So the tests see only what the entry points export and run without a build.
The package tests in `tests/package/`, which the `test:package` script runs after the build, check the packed package instead: a consumer project that installs it emits the declarations of its modules, type-checks them with the pinned and the minimum TypeScript, and runs on Node.js and Bun.
publint and attw of the build check `package.json` and the resolution of the declarations.

The alternatives:

- All tests of `tests/` on the built package through its real `exports` would check the consumer view without a test of its own.
  But they would need a fresh build before every run, and without one the name resolves to a stale `dist`.
