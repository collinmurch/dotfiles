# Entity Relationship Diagrams

Use ERDs to show database entities, attributes, and relationships.

## Entities and Attributes

```mermaid
erDiagram
    CUSTOMER {
        uuid id PK
        varchar email UK "NOT NULL"
        string name
        datetime created_at "DEFAULT NOW()"
    }
```

The attribute form is `type name key-markers "comment"`.

- Mermaid recognizes `PK`, `FK`, and `UK` as key markers. Separate multiple markers with commas.
- Put other constraints, such as `NOT NULL`, `DEFAULT`, `CHECK`, `NULLABLE`, or computed-column details, in the quoted comment.
- Common types include integers, `varchar`, `text`, `decimal`, `boolean`, dates and timestamps, `json`, `uuid`, and binary types. Use the type names that match the database.

## Relationships

```mermaid
erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE_ITEM : contains
    PRODUCT }o--|| CATEGORY : "belongs to"
```

Cardinality markers:

- `||` - exactly one
- `o|` or `|o` - zero or one
- `|{` or `}|` - one or more
- `o{` or `}o` - zero or more

Relationship lines:

- `--` - non-identifying relationship
- `..` - identifying relationship

## Common Models

One-to-one, one-to-many, optional, and many-to-many relationships use the same markers:

```mermaid
erDiagram
    USER ||--|| PROFILE : has
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--o| SHIPMENT : "shipped via"
    STUDENT ||--o{ ENROLLMENT : has
    COURSE ||--o{ ENROLLMENT : includes

    ENROLLMENT {
        uuid student_id FK, PK
        uuid course_id FK, PK
        date enrolled_at
    }
```

Self-references use the entity on both sides:

```mermaid
erDiagram
    CATEGORY ||--o{ CATEGORY : "parent of"

    CATEGORY {
        uuid id PK
        uuid parent_id FK "NULLABLE"
    }
```

A polymorphic association cannot express a database foreign key to several tables. Show the discriminator and target ID as attributes:

```mermaid
erDiagram
    COMMENT {
        uuid id PK
        varchar commentable_type "NOT NULL"
        uuid commentable_id "NOT NULL"
    }
```

## Authoring Guidance

- Use singular entity names and consistent casing.
- Model junction tables explicitly when their keys or attributes matter.
- Match each cardinality to the real optionality and count.
- Include keys and important constraints. Add timestamps, soft-delete fields, audit versions, indexes, and cached values only when they are part of the model being explained.
- Keep the ERD descriptive. Database normalization, index selection, and deletion policy still require design decisions outside Mermaid.
