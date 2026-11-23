# Instruções para o Claude

## Reiniciar containers

Sempre que o usuário pedir para reiniciar os containers, e também sempre que terminar a execução de um pedido do usuário (depois de editar, testar e fazer o commit), rode:

```
./deploy/request restart backend
./deploy/request restart frontend
```

Exceção: se o pedido terminar com um aviso "[Fila do chat: ainda há N pedido(s) na fila...]", NÃO rode deploy nem restart nesse pedido (só edite, teste e faça o commit). Faça o deploy e o restart apenas no último pedido da fila (o que não tem esse aviso), aplicando tudo o que ficou pendente dos pedidos anteriores.
