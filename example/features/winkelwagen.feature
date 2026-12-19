# language: nl
Functionaliteit: Winkelwagen in het Nederlands
  Stappen worden in het Nederlands geschreven, de stapdefinities blijven gewoon matchen op de tekst.

  Achtergrond:
    Gegeven the following products exist:
      | name  | price |
      | apple | 0.50  |

  Scenario: Een appel toevoegen
    Gegeven I have 1 apple in my basket
    Als I add apple in the cart
    Dan the cart contains 2 items
    En the total price is 1.00 euro
