@cart
Feature: Shopping cart
  In order to buy fruit
  As a customer
  I need to put products in my cart

  Background:
    Given the following products exist:
      | name  | price |
      | apple | 0.50  |
      | pear  | 0.75  |

  Scenario: Adding products
    Given I have 2 apples in my basket
    When I add pear in the cart
    And I put "apple" in the cart
    Then the cart contains 4 items
    And the total price is 2.25 euro

  Scenario: Removing products
    Given I have 3 apples in my basket
    When I remove 2 "apple" from the cart
    Then the cart contains 1 item

  Scenario: Leaving a note
    When I leave the following note:
      """
      Please deliver after 18:00
      """
    Then the note says "Please deliver after 18:00"

  Scenario Outline: Counting apples
    Given I have <amount> apples in my basket
    Then the cart contains <amount> items

    Examples:
      | amount |
      | 1      |
      | 5      |

  Scenario: Something that is not implemented yet
    Given I am logged in as "frank"
    Then the cart contains 0 items
