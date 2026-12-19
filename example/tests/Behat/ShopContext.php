<?php

declare(strict_types=1);

namespace App\Tests\Behat;

use Behat\Behat\Context\Context;
use Behat\Gherkin\Node\PyStringNode;
use Behat\Gherkin\Node\TableNode;
use Behat\Hook\BeforeScenario;
use Behat\Step\Given;
use Behat\Step\Then;
use Behat\Step\When;

final class ShopContext implements Context
{
    /** @var array<string, array{price: float, amount: int}> */
    private array $products = [];

    /** @var array<string, int> */
    private array $cart = [];

    private string $note = '';

    #[BeforeScenario]
    public function reset(): void
    {
        $this->cart = [];
        $this->note = '';
    }

    #[Given('the following products exist:')]
    public function theFollowingProductsExist(TableNode $table): void
    {
        foreach ($table->getColumnsHash() as $row) {
            $this->products[$row['name']] = ['price' => (float) $row['price'], 'amount' => 0];
        }
    }

    #[Given('I have :count apple(s) in my basket')]
    public function iHaveApplesInMyBasket(int $count): void
    {
        $this->cart['apple'] = $count;
    }

    #[When('I add/put :product in the cart')]
    public function iAddProductInTheCart(string $product): void
    {
        $this->cart[$product] = ($this->cart[$product] ?? 0) + 1;
    }

    #[When('/^I remove (\d+) "([^"]+)" from the cart$/')]
    public function iRemoveFromTheCart(int $amount, string $product): void
    {
        $this->cart[$product] = max(0, ($this->cart[$product] ?? 0) - $amount);
    }

    #[When('I leave the following note:')]
    public function iLeaveTheFollowingNote(PyStringNode $note): void
    {
        $this->note = $note->getRaw();
    }

    #[Then('/^the cart contains (\d+) items?$/')]
    public function theCartContainsItems(int $count): void
    {
        $actual = array_sum($this->cart);
        if ($actual !== $count) {
            throw new \RuntimeException(sprintf('Expected %d items, found %d', $count, $actual));
        }
    }

    #[Then('the total price is :amount euro')]
    public function theTotalPriceIs(float $amount): void
    {
        $total = 0.0;
        foreach ($this->cart as $product => $count) {
            $total += ($this->products[$product]['price'] ?? 0.0) * $count;
        }
        if (abs($total - $amount) > 0.001) {
            throw new \RuntimeException(sprintf('Expected total %.2f, found %.2f', $amount, $total));
        }
    }

    #[Then('the note says :text')]
    #[Then('/^the note says nothing$/')]
    public function theNoteSays(string $text = ''): void
    {
        if (trim($this->note) !== $text) {
            throw new \RuntimeException(sprintf('Unexpected note "%s"', $this->note));
        }
    }
}
