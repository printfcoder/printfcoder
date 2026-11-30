---
title: How We Turn UI/UX Prototypes into Production Code Without a Designer
description: How a small team with no dedicated designer turns interactive prototypes into components that ship, instead of rewriting every screen twice.
pubDate: 2026-11-16
tags: [learning, tech, ui]
lang: en
authorship: human-ai
draft: true
---

A team without a dedicated designer does not get to skip product experience. The work simply lands on the engineers instead. This article looks back at a recent round of desktop UI work and explains one thing: how engineers with no design background turn interface building from an intuitive craft into a repeatable, verifiable process.

## First, drop the assumption that a prototype is there to be copied

The first instinct is understandable. The prototype is already clickable and looks close to the finished product, so why not copy its code into the production tree and adjust the data? Once you try, three things in the prototype have no equivalent in production.

The first is fake data. The contacts, conversations, and posts in the prototype come from arrays hard-coded on the side. Copy them over and the screen renders, but every person and every piece of content is invented. The second is hard-coded copy. Labels such as "followers" or "block" are typed directly as strings, while production has to support multiple languages through a translation table. The third is private class names and color variables. The prototype uses its own naming and palette; production uses shared design tokens, which means colors, spacing, and corner radii are extracted into named variables so that theming and dark mode only change variable values, never the components.

Put these three together and the so-called minor adjustments become a rewrite: swap the data source, extract the copy, rename the styles, add requests and error handling. Almost nothing survives unchanged. Worse, the prototype and production now hold two copies of the same component, so every future interaction change has to be made twice, and the two versions drift apart sooner or later.

## Go back to one plain fact

When the work stalls, the most basic equation in React makes the situation clear: the interface is a function of state, and the same input always produces the same interface.

```
View = f(State)
```

A component does not ask where its data comes from. It only reads the props it is given. One consequence follows directly. Since the function does not care about the data source, the very same function acts as a prototype when fed mock data and as production when fed real data. The function itself does not change by a single character.

A hardware analogy helps. The component is a monitor, props are the signal cable, and mock data versus real data are two signal sources. The same monitor plays a movie from one source and shows a live camera feed from another. You only change the cable; you do not rebuild the monitor.

## Separate what stays the same from what changes

A component mixes two kinds of things. One kind is stable: layout, styling, keyboard behavior, empty and error states, and how the interface responds to a click. Prototype and production want exactly the same result here. The other kind must differ: where the data comes from, which endpoint a click calls, and which language the copy uses.

The usual approach tangles both kinds in one file, which is why the prototype version cannot be reused in production. We force a separation into three layers.

At the top is the render core. There is only one copy, referenced by both the prototype and production. Given data, it draws the interface deterministically and knows nothing about any data source. In the middle sits a type contract that defines the shape of the data, with no concrete values and no requests. At the bottom are two thin adapters. The prototype adapter feeds local mock data; the production adapter reads the real state store.

Take a search overlay as a concrete case. The contract states that the search model must carry the query, a status, grouped results, and a flag for whether more results exist. The prototype adapter shapes local mock arrays into this form. The production adapter subscribes to the real search state store, the front-end place where interface data is kept centrally, and shapes that state into the same form. Both sides end up rendering one identical line of code, with a data model of the exact same type.

The only remaining difference is where the data comes from. Once the data is shaped into the contract, the worlds merge.

## Can data drift be stopped while the code is being typed?

Even after the split, one risk remains. The prototype mock uses its own field names, while the contract uses another set, joined by a conversion function. Wherever a conversion exists, a field can be missed, an enum can be misspelled, and formatting logic can diverge. That conversion point is exactly where data drift lives.

The fix is to make the mock obey the contract directly instead of defining its own type. This takes two steps.

First, split the serializable part of the contract out of the rest. Plain text, numbers, booleans, and enums, anything that survives a JSON round trip, goes into a data core. Interface nodes and callback functions, which cannot be serialized, stay with the adapter for assembly.

Second, declare the prototype mock as the data core type. TypeScript's `satisfies` operator does the work:

```ts
export const aFixture = {
  query: 'chenyu',
  status: 'a-status-that-does-not-exist',
  // ...
} satisfies SearchSurfaceData;
```

With a wrong status value, the editor marks the line red and the code never compiles. We verified this on purpose: an illegal enum, an unknown result type, and a missing required field were each rejected by the type checker immediately. Errors of this kind never reach runtime — they are blocked the moment the code is typed.

Alongside this, we fixed the boundary scenarios into a named set of fixtures: ready, blank, no result, loading, error, and long text. One set of fixtures serves three consumers: the component's own behavior tests, the prototype sample board, and the production adapter tests. The shape the prototype sees and the production contract are physically the same type, not two documents kept in sync by hand.

## Discipline has to be enforced by machines, not memory

After the boundaries are drawn, the real difficulty is keeping them from decaying over time. People take shortcuts, and a single imported state store inside the shared component blurs the boundary again. So the rules do not live only in documents. They run as continuous checks.

A dependency check blocks reverse imports. If a shared component pulls in a state manager, a request library, an internationalization framework, or an icon library, the check fails. It may only depend on React and the most basic interface primitives. A style check guards the class namespace. Application code must not redefine the shared component's classes; it can only attach its own legacy classes through injection. Another check scans the prototype for raw form elements and forbids hand-written controls that bypass the primitives. Existing violations are recorded as debt that may only shrink.

The checks make the boundary a property that does not depend on anyone's memory.

## Not every interface should be shared

It matters as much to state what should not be done. Interface components fall into three layers by how reusable they are, and the closer to concrete business logic, the less they should be shared.

At the bottom are primitives such as buttons, inputs, menus, and avatars. The prototype and production already share these directly, with no adapter. In the middle sit stateful composite components such as the search overlay, the identity card, and the conversation list, which are the subject of this work and need a thin adapter. At the top are strong business workflows such as a contact approval flow or a group creation dialog, which span several components and carry their own state machines. They stay in their respective hosts by design rather than being forced into reuse.

One more point deserves honesty. The adapter layer can never be removed. Real data always has to be wired somewhere, and that is an information boundary, not a code-quality problem. This approach removes the rewrite of the interface, not the wiring of data. What can be shared is the shape of the data and the set of boundary scenarios. What cannot be shared is how data becomes a rendered node and which side effect a click triggers, and those are rightly the host's responsibility.

## Where experience ability comes from without a designer

Back to the original question. With no designer on the team, what does product experience ability actually rest on?

It does not rest on aesthetic talent. It rests on the ability to turn each subjective judgment, step by step, into an executable constraint. How large a corner radius should be, when a focus ring appears, which color carries which meaning: these start as vague matters of taste. What we do is settle them one by one into design tokens, type contracts, fixture scenarios, and machine checks. Once a judgment becomes a constraint, it no longer depends on someone's state of mind on a given day, and it cannot silently erode under a deadline.

The prototype changes role because of this. It is no longer a throwaway demonstration. It is a draft of the product, written from the first line in a shape that can grow into production. The measure of maturity is not how many old components have been migrated. It is whether new components need migrating at all. When the only difference between prototype and production is the data wiring, experience ability has truly become part of the engineering.

## Closing

None of this was designed up front and then implemented. Each layer was forced out by a concrete problem: copying a prototype collided with mock data and private styles, which forced the split between the stable interface and the changing data; the conversion could still drift, which forced the mock to obey the contract directly. Each solved layer revealed the next.

None of these judgments came from aesthetic taste. They are all engineering boundaries a machine can check.
