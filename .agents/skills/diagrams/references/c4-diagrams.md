# C4 Model Diagrams

The C4 model provides four levels of software architecture:

1. System context shows people, the system, and external systems.
2. Container shows applications, services, data stores, and queues inside a system.
3. Component shows the internal parts of one container.
4. Code shows implementation details. Use a Mermaid class diagram for this level.

## System Context

```mermaid
C4Context
    title System Context for Banking

    Person(customer, "Customer", "Manages accounts")
    Person_Ext(auditor, "Auditor", "Reviews records")
    System(banking, "Banking System", "Provides account services")
    System_Ext(email, "Email System", "Sends messages")
    SystemDb(ledger, "Ledger", "Stores balances")
    SystemDb_Ext(archive, "Archive", "Stores audit records")
    SystemQueue(events, "Events", "Publishes changes")
    SystemQueue_Ext(alerts, "Alerts", "Receives alerts")

    Rel(customer, banking, "Uses")
    Rel(banking, email, "Sends email", "HTTPS")
    BiRel(banking, ledger, "Reads and writes")
```

Use `_Ext` for people and systems outside the scope boundary.

## Containers

```mermaid
C4Container
    title Containers for Banking

    Person(customer, "Customer")
    System_Ext(email, "Email System")

    Container_Boundary(banking, "Banking System") {
        Container(web, "Web Application", "React", "Delivers the UI")
        Container(api, "API", "Go", "Provides account operations")
        ContainerDb(db, "Database", "PostgreSQL", "Stores account data")
        ContainerQueue(queue, "Events", "Kafka", "Publishes changes")
        Container_Ext(risk, "Risk Service", "REST", "Scores transfers")
    }

    Rel(customer, web, "Uses", "HTTPS")
    Rel(web, api, "Calls", "HTTPS/JSON")
    Rel(api, db, "Reads and writes", "SQL")
    Rel(api, queue, "Publishes", "Kafka")
    Rel(api, risk, "Scores transfers", "HTTPS")
    Rel(api, email, "Sends messages")
```

`Container_Boundary(id, label) { ... }` groups the containers inside the system or subsystem.

## Components

```mermaid
C4Component
    title Components in the API

    Container(web, "Web Application", "React")
    ContainerDb(db, "Database", "PostgreSQL")

    Container_Boundary(api, "API") {
        Component(controller, "Controller", "HTTP", "Handles requests")
        Component(service, "Account Service", "Go", "Applies rules")
        Component(repository, "Repository", "SQL", "Loads accounts")
    }

    Rel(web, controller, "Calls", "HTTPS")
    Rel(controller, service, "Uses")
    Rel(service, repository, "Uses")
    Rel(repository, db, "Reads and writes", "SQL")
```

## Relationship Layout

Relationships accept an optional technology argument:

```mermaid
C4Context
    System(a, "System A")
    System(b, "System B")
    Rel(a, b, "Sends data")
    Rel(b, a, "Returns results", "HTTPS/JSON")
    UpdateRelStyle(a, b, $offsetX="-40", $offsetY="-20")
```

Use `UpdateRelStyle` only when the default label position is unclear.

## Authoring Guidance

- Choose the level for the audience. Do not mix several abstraction levels in one diagram.
- Keep names consistent across related diagrams.
- Use boundaries to show ownership and scope.
- Show important relationships and protocols, not every possible call.
- Mark external people and systems clearly.
