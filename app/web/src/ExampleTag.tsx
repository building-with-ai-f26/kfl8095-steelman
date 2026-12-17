// The one word that marks a starter steelman (M-09): "Example", as GitHub
// marks a template repository "Public template" beside its name. Its hint says
// whose arguments and votes it opened with. It stays if the owner changes the
// steelman, because the example people's votes stay too.

const FROM_EXAMPLE_PEOPLE = "The first arguments and votes here are from example people.";

export function ExampleTag({ className }: { className: string }) {
  return (
    <span className={className} role="img" tabIndex={0} aria-label={FROM_EXAMPLE_PEOPLE} data-tooltip={FROM_EXAMPLE_PEOPLE}>
      Example
    </span>
  );
}
