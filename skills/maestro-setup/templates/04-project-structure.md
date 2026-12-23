# Project Structure

TODO: replace this scaffold with the Project Structure of {{PROJECT}}. A developer must be able to place a new file correctly from this document alone. Remove this instruction before running `maestro setup check`.

## Project Structure

### Folder layout

TODO: replace the example tree with the real folder and file layout.

```
src/
  transport/
  domain/
  repositories/
tests/
scripts/
```

### Responsibilities by folder

| Folder | Responsibility | May contain |
|---|---|---|
| src/ | Runtime code | Application modules |
| tests/ | Automated tests | Test files and fixtures |
| scripts/ | Maintenance commands | Standalone build or maintenance scripts |

### Where things live

TODO: state where services, models, interfaces, repositories, configuration and tests live, and where a new file belongs.

## Naming Conventions

TODO: define the naming rules for files, classes, components, tables and domain identifiers.

| Item | Convention | Example |
|---|---|---|
| Files | kebab-case | `order-service.js` |
| Classes | PascalCase | `OrderService` |
| Functions | camelCase | `createOrder` |
| Database tables | snake_case plural | `order_lines` |
| Domain identifiers | Glossary vocabulary | `orderId` |
